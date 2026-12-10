require('dotenv').config();
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const { getDb, initSchema } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'micuota-secret-key-2026';

const DB_FILE = path.join(__dirname, 'micuota.db');
const needsSeed = !fs.existsSync(DB_FILE);
const db = getDb();
initSchema(db);

if (needsSeed) {
  console.log('Primera ejecución: poblando base de datos...');
  const { seedDb } = require('./seed');
  seedDb(db);
}

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- Auth middleware ---
function auth(req, res, next) {
  const header = req.headers.authorization;
  if (!header) return res.status(401).json({ error: 'Token requerido' });
  const token = header.replace('Bearer ', '');
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Token inválido' });
  }
}

function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Solo administradores' });
  next();
}

// --- Auth routes ---
app.post('/api/login', (req, res) => {
  const { email, password } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !bcrypt.compareSync(password, user.password)) {
    return res.status(401).json({ error: 'Credenciales incorrectas' });
  }
  const token = jwt.sign({ id: user.id, name: user.name, email: user.email, role: user.role, family_id: user.family_id }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role, family_id: user.family_id } });
});

app.post('/api/register', auth, adminOnly, (req, res) => {
  const { name, email, password, role, family_id } = req.body;
  if (!name || !email || !password) return res.status(400).json({ error: 'Faltan campos obligatorios' });
  const hashed = bcrypt.hashSync(password, 10);
  try {
    const result = db.prepare('INSERT INTO users (name, email, password, role, family_id) VALUES (?,?,?,?,?)').run(name, email, hashed, role || 'parent', family_id || null);
    res.json({ id: result.lastInsertRowid });
  } catch (e) {
    res.status(400).json({ error: 'Email ya registrado' });
  }
});

// --- Dashboard ---
app.get('/api/dashboard', auth, (req, res) => {
  const totalIncome = db.prepare("SELECT COALESCE(SUM(amount),0) as total FROM movements WHERE type='income'").get().total;
  const totalExpense = db.prepare("SELECT COALESCE(SUM(amount),0) as total FROM movements WHERE type='expense'").get().total;
  const totalFamilies = db.prepare('SELECT COUNT(*) as c FROM families').get().c;

  const pendingPayments = db.prepare(`
    SELECT COUNT(DISTINCT family_id) as c FROM fee_payments WHERE status IN ('pending','overdue')
  `).get().c;

  const chart = db.prepare(`
    SELECT
      strftime('%Y-%m', date) as month,
      SUM(CASE WHEN type='income' THEN amount ELSE 0 END) as income,
      SUM(CASE WHEN type='expense' THEN amount ELSE 0 END) as expense
    FROM movements
    WHERE date >= date('now', '-6 months')
    GROUP BY month
    ORDER BY month
  `).all();

  const recent = db.prepare('SELECT * FROM movements ORDER BY date DESC, id DESC LIMIT 5').all();

  res.json({ totalIncome, totalExpense, balance: totalIncome - totalExpense, pendingPayments, totalFamilies, chart, recent });
});

// --- Movements ---
app.get('/api/movements', auth, (req, res) => {
  const { type } = req.query;
  let rows;
  if (type && type !== 'all') {
    rows = db.prepare('SELECT * FROM movements WHERE type = ? ORDER BY date DESC, id DESC').all(type);
  } else {
    rows = db.prepare('SELECT * FROM movements ORDER BY date DESC, id DESC').all();
  }
  res.json(rows);
});

app.post('/api/movements', auth, adminOnly, (req, res) => {
  const { date, type, concept, detail, amount, category } = req.body;
  if (!date || !type || !concept || !amount) return res.status(400).json({ error: 'Faltan campos' });
  const result = db.prepare('INSERT INTO movements (date, type, concept, detail, amount, category, created_by) VALUES (?,?,?,?,?,?,?)').run(date, type, concept, detail || '', amount, category || '', req.user.id);
  const row = db.prepare('SELECT * FROM movements WHERE id = ?').get(result.lastInsertRowid);
  res.json(row);
});

app.delete('/api/movements/:id', auth, adminOnly, (req, res) => {
  db.prepare('DELETE FROM movements WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// --- Families ---
app.get('/api/families', auth, (req, res) => {
  const families = db.prepare('SELECT * FROM families ORDER BY student_name').all();

  const enriched = families.map(f => {
    const payments = db.prepare('SELECT status FROM fee_payments WHERE family_id = ?').all(f.id);
    const hasOverdue = payments.some(p => p.status === 'overdue');
    const hasPending = payments.some(p => p.status === 'pending');

    let status = 'paid';
    if (hasOverdue) status = 'overdue';
    else if (hasPending) status = 'pending';

    const debt = db.prepare(`
      SELECT COALESCE(SUM(fees.amount), 0) as total
      FROM fee_payments
      JOIN fees ON fees.id = fee_payments.fee_id
      WHERE fee_payments.family_id = ? AND fee_payments.status != 'paid'
    `).get(f.id).total;

    return { ...f, status, debt };
  });

  res.json(enriched);
});

app.post('/api/families', auth, adminOnly, (req, res) => {
  const { student_name, parent_name, email, phone } = req.body;
  if (!student_name || !parent_name) return res.status(400).json({ error: 'Faltan campos' });
  const result = db.prepare('INSERT INTO families (student_name, parent_name, email, phone) VALUES (?,?,?,?)').run(student_name, parent_name, email || '', phone || '');
  const fam = db.prepare('SELECT * FROM families WHERE id = ?').get(result.lastInsertRowid);

  // Auto-create pending fee_payments for existing fees
  const fees = db.prepare('SELECT id FROM fees').all();
  const insertPayment = db.prepare('INSERT INTO fee_payments (fee_id, family_id, status) VALUES (?,?,?)');
  for (const fee of fees) insertPayment.run(fee.id, fam.id, 'pending');

  res.json(fam);
});

app.delete('/api/families/:id', auth, adminOnly, (req, res) => {
  db.prepare('DELETE FROM fee_payments WHERE family_id = ?').run(req.params.id);
  db.prepare('DELETE FROM families WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// --- Fees ---
app.get('/api/fees', auth, (req, res) => {
  const fees = db.prepare('SELECT * FROM fees ORDER BY due_date DESC').all();
  const totalFamilies = db.prepare('SELECT COUNT(*) as c FROM families').get().c;

  const enriched = fees.map(f => {
    const paid = db.prepare("SELECT COUNT(*) as c FROM fee_payments WHERE fee_id = ? AND status = 'paid'").get(f.id).c;
    return { ...f, paid, total: totalFamilies, pending: totalFamilies - paid };
  });

  res.json(enriched);
});

app.post('/api/fees', auth, adminOnly, (req, res) => {
  const { name, amount, due_date } = req.body;
  if (!name || !amount || !due_date) return res.status(400).json({ error: 'Faltan campos' });
  const result = db.prepare('INSERT INTO fees (name, amount, due_date) VALUES (?,?,?)').run(name, amount, due_date);

  // Create pending payments for all families
  const families = db.prepare('SELECT id FROM families').all();
  const insertPayment = db.prepare('INSERT INTO fee_payments (fee_id, family_id, status) VALUES (?,?,?)');
  for (const fam of families) insertPayment.run(result.lastInsertRowid, fam.id, 'pending');

  const fee = db.prepare('SELECT * FROM fees WHERE id = ?').get(result.lastInsertRowid);
  res.json(fee);
});

app.delete('/api/fees/:id', auth, adminOnly, (req, res) => {
  db.prepare('DELETE FROM fee_payments WHERE fee_id = ?').run(req.params.id);
  db.prepare('DELETE FROM fees WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// --- Fee payments ---
app.put('/api/fees/:feeId/pay/:familyId', auth, adminOnly, (req, res) => {
  const { feeId, familyId } = req.params;
  db.prepare("UPDATE fee_payments SET status = 'paid', paid_at = datetime('now') WHERE fee_id = ? AND family_id = ?").run(feeId, familyId);
  res.json({ ok: true });
});

app.put('/api/fees/:feeId/unpay/:familyId', auth, adminOnly, (req, res) => {
  const { feeId, familyId } = req.params;
  db.prepare("UPDATE fee_payments SET status = 'pending', paid_at = NULL WHERE fee_id = ? AND family_id = ?").run(feeId, familyId);
  res.json({ ok: true });
});

app.get('/api/fees/:feeId/payments', auth, (req, res) => {
  const rows = db.prepare(`
    SELECT fp.*, f.student_name, f.parent_name
    FROM fee_payments fp
    JOIN families f ON f.id = fp.family_id
    WHERE fp.fee_id = ?
    ORDER BY f.student_name
  `).all(req.params.feeId);
  res.json(rows);
});

// --- Reports ---
app.get('/api/reports', auth, (req, res) => {
  const totalIncome = db.prepare("SELECT COALESCE(SUM(amount),0) as total FROM movements WHERE type='income'").get().total;
  const totalExpense = db.prepare("SELECT COALESCE(SUM(amount),0) as total FROM movements WHERE type='expense'").get().total;

  const totalFamilies = db.prepare('SELECT COUNT(*) as c FROM families').get().c;
  const paidFamilies = db.prepare(`
    SELECT COUNT(*) as c FROM families WHERE id NOT IN (
      SELECT DISTINCT family_id FROM fee_payments WHERE status != 'paid'
    )
  `).get().c;

  const expensesByCategory = db.prepare(`
    SELECT COALESCE(category, 'Sin categoría') as name, SUM(amount) as total
    FROM movements WHERE type = 'expense'
    GROUP BY category ORDER BY total DESC
  `).all();

  const totalExp = expensesByCategory.reduce((s, e) => s + e.total, 0) || 1;
  const categories = expensesByCategory.map(c => ({ ...c, pct: Math.round((c.total / totalExp) * 100) }));

  const feeSummary = db.prepare(`
    SELECT f.name,
      SUM(CASE WHEN fp.status = 'paid' THEN f.amount ELSE 0 END) as collected,
      SUM(CASE WHEN fp.status != 'paid' THEN f.amount ELSE 0 END) as missing
    FROM fees f
    JOIN fee_payments fp ON fp.fee_id = f.id
    GROUP BY f.id ORDER BY f.due_date DESC
  `).all();

  res.json({ totalIncome, totalExpense, paidFamilies, totalFamilies, pctCollection: totalFamilies ? Math.round((paidFamilies / totalFamilies) * 100) : 0, categories, feeSummary });
});

// --- My family (parent view) ---
app.get('/api/my-family', auth, (req, res) => {
  if (!req.user.family_id) return res.json(null);
  const family = db.prepare('SELECT * FROM families WHERE id = ?').get(req.user.family_id);
  const payments = db.prepare(`
    SELECT fp.*, f.name as fee_name, f.amount, f.due_date
    FROM fee_payments fp
    JOIN fees f ON f.id = fp.fee_id
    WHERE fp.family_id = ?
    ORDER BY f.due_date DESC
  `).all(req.user.family_id);
  res.json({ family, payments });
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`MiCuota corriendo en http://localhost:${PORT}`);
});

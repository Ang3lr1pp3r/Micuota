require('dotenv').config();
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const path = require('path');
const { getDb, initSchema } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'micuota-secret-key-2026';

const db = getDb();

async function q(sql, args) { return (await db.execute({ sql, args })).rows; }
async function q1(sql, args) { const r = await db.execute({ sql, args }); return r.rows[0] || null; }
async function run(sql, args) { return db.execute({ sql, args }); }

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function auth(req, res, next) {
  const header = req.headers.authorization;
  if (!header) return res.status(401).json({ error: 'Token requerido' });
  try {
    req.user = jwt.verify(header.replace('Bearer ', ''), JWT_SECRET);
    next();
  } catch { res.status(401).json({ error: 'Token inválido' }); }
}

function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Solo administradores' });
  next();
}

// --- Auth ---
app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await q1('SELECT * FROM users WHERE email = ?', [email]);
    if (!user || !bcrypt.compareSync(password, user.password)) {
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }
    const token = jwt.sign({ id: user.id, name: user.name, email: user.email, role: user.role, family_id: user.family_id }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role, family_id: user.family_id } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/register', auth, adminOnly, async (req, res) => {
  try {
    const { name, email, password, role, family_id } = req.body;
    if (!name || !email || !password) return res.status(400).json({ error: 'Faltan campos obligatorios' });
    const hashed = bcrypt.hashSync(password, 10);
    const result = await run('INSERT INTO users (name, email, password, role, family_id) VALUES (?,?,?,?,?)', [name, email, hashed, role || 'parent', family_id || null]);
    res.json({ id: Number(result.lastInsertRowid) });
  } catch (e) { res.status(400).json({ error: 'Email ya registrado' }); }
});

app.get('/api/users', auth, adminOnly, async (req, res) => {
  try {
    const rows = await q('SELECT u.id, u.name, u.email, u.role, u.family_id, f.student_name as family_student FROM users u LEFT JOIN families f ON u.family_id = f.id ORDER BY u.role, u.name');
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/users/:id', auth, adminOnly, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (id === req.user.id) return res.status(400).json({ error: 'No puedes eliminarte a ti mismo' });
    await run('DELETE FROM users WHERE id = ?', [id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- Dashboard ---
app.get('/api/dashboard', auth, async (req, res) => {
  try {
    const inc = await q1("SELECT COALESCE(SUM(amount),0) as total FROM movements WHERE type='income'");
    const exp = await q1("SELECT COALESCE(SUM(amount),0) as total FROM movements WHERE type='expense'");
    const fam = await q1('SELECT COUNT(*) as c FROM families');
    const pend = await q1("SELECT COUNT(DISTINCT family_id) as c FROM fee_payments WHERE status IN ('pending','overdue')");
    const chart = await q(`
      SELECT strftime('%Y-%m', date) as month,
        SUM(CASE WHEN type='income' THEN amount ELSE 0 END) as income,
        SUM(CASE WHEN type='expense' THEN amount ELSE 0 END) as expense
      FROM movements WHERE date >= date('now', '-6 months')
      GROUP BY month ORDER BY month
    `);
    const recent = await q('SELECT * FROM movements ORDER BY date DESC, id DESC LIMIT 5');
    const totalIncome = Number(inc.total);
    const totalExpense = Number(exp.total);
    res.json({ totalIncome, totalExpense, balance: totalIncome - totalExpense, pendingPayments: Number(pend.c), totalFamilies: Number(fam.c), chart, recent });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- Movements ---
app.get('/api/movements', auth, async (req, res) => {
  try {
    const { type } = req.query;
    const rows = (type && type !== 'all')
      ? await q('SELECT * FROM movements WHERE type = ? ORDER BY date DESC, id DESC', [type])
      : await q('SELECT * FROM movements ORDER BY date DESC, id DESC');
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/movements', auth, adminOnly, async (req, res) => {
  try {
    const { date, type, concept, detail, amount, category } = req.body;
    if (!date || !type || !concept || !amount) return res.status(400).json({ error: 'Faltan campos' });
    const result = await run('INSERT INTO movements (date, type, concept, detail, amount, category, created_by) VALUES (?,?,?,?,?,?,?)', [date, type, concept, detail || '', amount, category || '', req.user.id]);
    const row = await q1('SELECT * FROM movements WHERE id = ?', [Number(result.lastInsertRowid)]);
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/movements/:id', auth, adminOnly, async (req, res) => {
  try {
    await run('DELETE FROM movements WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- Families ---
app.get('/api/families', auth, async (req, res) => {
  try {
    const families = await q('SELECT * FROM families ORDER BY student_name');
    const enriched = [];
    for (const f of families) {
      const payments = await q('SELECT status FROM fee_payments WHERE family_id = ?', [f.id]);
      const hasOverdue = payments.some(p => p.status === 'overdue');
      const hasPending = payments.some(p => p.status === 'pending');
      let status = 'paid';
      if (hasOverdue) status = 'overdue';
      else if (hasPending) status = 'pending';
      const debtRow = await q1("SELECT COALESCE(SUM(fees.amount), 0) as total FROM fee_payments JOIN fees ON fees.id = fee_payments.fee_id WHERE fee_payments.family_id = ? AND fee_payments.status != 'paid'", [f.id]);
      enriched.push({ ...f, status, debt: Number(debtRow.total) });
    }
    res.json(enriched);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/families', auth, adminOnly, async (req, res) => {
  try {
    const { student_name, parent_name, email, phone } = req.body;
    if (!student_name || !parent_name) return res.status(400).json({ error: 'Faltan campos' });
    const result = await run('INSERT INTO families (student_name, parent_name, email, phone) VALUES (?,?,?,?)', [student_name, parent_name, email || '', phone || '']);
    const famId = Number(result.lastInsertRowid);
    const fam = await q1('SELECT * FROM families WHERE id = ?', [famId]);
    const fees = await q('SELECT id FROM fees');
    for (const fee of fees) await run('INSERT INTO fee_payments (fee_id, family_id, status) VALUES (?,?,?)', [fee.id, famId, 'pending']);
    res.json(fam);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/families/:id', auth, adminOnly, async (req, res) => {
  try {
    await run('DELETE FROM fee_payments WHERE family_id = ?', [req.params.id]);
    await run('DELETE FROM families WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- Fees ---
app.get('/api/fees', auth, async (req, res) => {
  try {
    const fees = await q('SELECT * FROM fees ORDER BY due_date DESC');
    const totalFam = await q1('SELECT COUNT(*) as c FROM families');
    const total = Number(totalFam.c);
    const enriched = [];
    for (const f of fees) {
      const paidRow = await q1("SELECT COUNT(*) as c FROM fee_payments WHERE fee_id = ? AND status = 'paid'", [f.id]);
      const paid = Number(paidRow.c);
      enriched.push({ ...f, paid, total, pending: total - paid });
    }
    res.json(enriched);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/fees', auth, adminOnly, async (req, res) => {
  try {
    const { name, amount, due_date } = req.body;
    if (!name || !amount || !due_date) return res.status(400).json({ error: 'Faltan campos' });
    const result = await run('INSERT INTO fees (name, amount, due_date) VALUES (?,?,?)', [name, amount, due_date]);
    const feeId = Number(result.lastInsertRowid);
    const families = await q('SELECT id FROM families');
    for (const fam of families) await run('INSERT INTO fee_payments (fee_id, family_id, status) VALUES (?,?,?)', [feeId, fam.id, 'pending']);
    const fee = await q1('SELECT * FROM fees WHERE id = ?', [feeId]);
    res.json(fee);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/fees/:id', auth, adminOnly, async (req, res) => {
  try {
    await run('DELETE FROM fee_payments WHERE fee_id = ?', [req.params.id]);
    await run('DELETE FROM fees WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- Fee payments ---
app.put('/api/fees/:feeId/pay/:familyId', auth, adminOnly, async (req, res) => {
  try {
    await run("UPDATE fee_payments SET status = 'paid', paid_at = datetime('now') WHERE fee_id = ? AND family_id = ?", [req.params.feeId, req.params.familyId]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/fees/:feeId/unpay/:familyId', auth, adminOnly, async (req, res) => {
  try {
    await run("UPDATE fee_payments SET status = 'pending', paid_at = NULL WHERE fee_id = ? AND family_id = ?", [req.params.feeId, req.params.familyId]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/fees/:feeId/payments', auth, async (req, res) => {
  try {
    const rows = await q(`
      SELECT fp.*, f.student_name, f.parent_name
      FROM fee_payments fp JOIN families f ON f.id = fp.family_id
      WHERE fp.fee_id = ? ORDER BY f.student_name
    `, [req.params.feeId]);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- Reports ---
app.get('/api/reports', auth, async (req, res) => {
  try {
    const inc = await q1("SELECT COALESCE(SUM(amount),0) as total FROM movements WHERE type='income'");
    const exp = await q1("SELECT COALESCE(SUM(amount),0) as total FROM movements WHERE type='expense'");
    const totalFam = await q1('SELECT COUNT(*) as c FROM families');
    const paidFam = await q1("SELECT COUNT(*) as c FROM families WHERE id NOT IN (SELECT DISTINCT family_id FROM fee_payments WHERE status != 'paid')");
    const expCat = await q("SELECT COALESCE(category, 'Sin categoría') as name, SUM(amount) as total FROM movements WHERE type = 'expense' GROUP BY category ORDER BY total DESC");
    const totalExp = expCat.reduce((s, e) => s + Number(e.total), 0) || 1;
    const categories = expCat.map(c => ({ ...c, total: Number(c.total), pct: Math.round((Number(c.total) / totalExp) * 100) }));
    const feeSummary = await q("SELECT f.name, SUM(CASE WHEN fp.status = 'paid' THEN f.amount ELSE 0 END) as collected, SUM(CASE WHEN fp.status != 'paid' THEN f.amount ELSE 0 END) as missing FROM fees f JOIN fee_payments fp ON fp.fee_id = f.id GROUP BY f.id ORDER BY f.due_date DESC");
    const totalIncome = Number(inc.total);
    const totalExpense = Number(exp.total);
    const totalFamilies = Number(totalFam.c);
    const paidFamilies = Number(paidFam.c);
    res.json({ totalIncome, totalExpense, paidFamilies, totalFamilies, pctCollection: totalFamilies ? Math.round((paidFamilies / totalFamilies) * 100) : 0, categories, feeSummary });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// --- My family ---
app.get('/api/my-family', auth, async (req, res) => {
  try {
    if (!req.user.family_id) return res.json(null);
    const family = await q1('SELECT * FROM families WHERE id = ?', [req.user.family_id]);
    const payments = await q('SELECT fp.*, f.name as fee_name, f.amount, f.due_date FROM fee_payments fp JOIN fees f ON f.id = fp.fee_id WHERE fp.family_id = ? ORDER BY f.due_date DESC', [req.user.family_id]);
    res.json({ family, payments });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

async function start() {
  await initSchema(db);
  const check = await q1('SELECT COUNT(*) as c FROM users');
  if (Number(check.c) === 0) {
    console.log('Primera ejecución: poblando base de datos...');
    const { seedDb } = require('./seed');
    await seedDb(db);
  }
  app.listen(PORT, () => console.log(`MiCuota corriendo en http://localhost:${PORT}`));
}

start().catch(e => { console.error('Error al iniciar:', e); process.exit(1); });

const bcrypt = require('bcryptjs');

function seedDb(db) {
  db.exec(`
    DELETE FROM fee_payments;
    DELETE FROM fees;
    DELETE FROM movements;
    DELETE FROM users;
    DELETE FROM families;
  `);

  const hash = bcrypt.hashSync('admin123', 10);
  const parentHash = bcrypt.hashSync('parent123', 10);

  const families = [
    ['Sofía Rodríguez','Carolina Rodríguez','c.rodriguez@mail.com','+56 9 8765 4321'],
    ['Matías Muñoz','Andrea Muñoz','a.munoz@mail.com','+56 9 7654 3210'],
    ['Valentina Soto','Marcela Soto','m.soto@mail.com','+56 9 6543 2109'],
    ['Benjamín Pérez','Juan Pérez','j.perez@mail.com','+56 9 5432 1098'],
    ['Isidora González','Patricia González','p.gonzalez@mail.com','+56 9 4321 0987'],
    ['Lucas Torres','Roberto Torres','r.torres@mail.com','+56 9 3210 9876'],
    ['Amanda Díaz','Carla Díaz','c.diaz@mail.com','+56 9 2109 8765'],
    ['Tomás Morales','Felipe Morales','f.morales@mail.com','+56 9 1098 7654'],
    ['Emilia Vargas','Daniela Vargas','d.vargas@mail.com','+56 9 0987 6543'],
    ['Martín Fernández','Alejandro Fernández','a.fernandez@mail.com','+56 9 9876 5432'],
    ['Catalina Castro','Isabel Castro','i.castro@mail.com','+56 9 8765 4320'],
    ['Agustín Reyes','Carmen Reyes','c.reyes@mail.com','+56 9 7654 3209'],
    ['Florencia Herrera','Lorena Herrera','l.herrera@mail.com','+56 9 6543 2108'],
    ['Joaquín Silva','Miguel Silva','m.silva@mail.com','+56 9 5432 1097'],
    ['Antonella Vega','Paola Vega','p.vega@mail.com','+56 9 4321 0986'],
  ];

  const insertFamily = db.prepare('INSERT INTO families (student_name, parent_name, email, phone) VALUES (?,?,?,?)');
  for (const f of families) insertFamily.run(...f);

  db.prepare('INSERT INTO users (name, email, password, role) VALUES (?,?,?,?)').run('Tesorero/a', 'admin@curso4a.cl', hash, 'admin');
  db.prepare('INSERT INTO users (name, email, password, role, family_id) VALUES (?,?,?,?,?)').run('Carolina Rodríguez', 'c.rodriguez@mail.com', parentHash, 'parent', 1);
  db.prepare('INSERT INTO users (name, email, password, role, family_id) VALUES (?,?,?,?,?)').run('Andrea Muñoz', 'a.munoz@mail.com', parentHash, 'parent', 2);
  db.prepare('INSERT INTO users (name, email, password, role, family_id) VALUES (?,?,?,?,?)').run('Juan Pérez', 'j.perez@mail.com', parentHash, 'parent', 4);

  const movements = [
    ['2026-12-09','income','Cuota Diciembre','Fam. Rodríguez',15000,'Cuotas'],
    ['2026-12-08','income','Cuota Diciembre','Fam. Muñoz',15000,'Cuotas'],
    ['2026-12-07','expense','Materiales graduación','Tienda El Lápiz',35000,'Materiales'],
    ['2026-12-05','income','Cuota Diciembre','Fam. Soto',15000,'Cuotas'],
    ['2026-12-04','income','Cuota Noviembre (atrasada)','Fam. Pérez',15000,'Cuotas'],
    ['2026-12-03','expense','Arriendo bus paseo','Transportes Sur',85000,'Transporte'],
    ['2026-12-01','income','Venta rifas','Evento bingo',120000,'Eventos'],
    ['2026-11-28','expense','Premios bingo','Librería Central',42000,'Premios'],
    ['2026-11-25','income','Cuota Noviembre','Fam. González',15000,'Cuotas'],
    ['2026-11-25','income','Cuota Noviembre','Fam. Torres',15000,'Cuotas'],
    ['2026-11-20','expense','Decoración sala','Bazar Escolar',18500,'Decoración'],
    ['2026-11-15','income','Cuota Noviembre','Fam. Díaz',15000,'Cuotas'],
    ['2026-11-10','income','Cuota Noviembre','Fam. Morales',15000,'Cuotas'],
    ['2026-11-05','income','Cuota Octubre','Fam. Vargas',15000,'Cuotas'],
    ['2026-10-30','expense','Fotógrafo evento','Foto Escolar Ltda',25000,'Servicios'],
    ['2026-10-28','income','Cuota Octubre','Fam. Fernández',15000,'Cuotas'],
    ['2026-10-25','income','Cuota Octubre','Fam. Castro',15000,'Cuotas'],
    ['2026-10-20','income','Donación','Apod. anónimo',50000,'Donaciones'],
    ['2026-10-15','income','Cuota Octubre','Fam. Reyes',15000,'Cuotas'],
    ['2026-10-10','expense','Insumos fiesta','Supermercado',12000,'Materiales'],
  ];

  const insertMov = db.prepare('INSERT INTO movements (date, type, concept, detail, amount, category, created_by) VALUES (?,?,?,?,?,?,1)');
  for (const m of movements) insertMov.run(...m);

  const insertFee = db.prepare('INSERT INTO fees (name, amount, due_date) VALUES (?,?,?)');
  insertFee.run('Cuota Octubre 2026', 15000, '2026-10-15');
  insertFee.run('Cuota Noviembre 2026', 15000, '2026-11-15');
  insertFee.run('Cuota Diciembre 2026', 15000, '2026-12-15');
  insertFee.run('Fondo Graduación', 25000, '2026-12-20');

  const insertPayment = db.prepare('INSERT INTO fee_payments (fee_id, family_id, status, paid_at) VALUES (?,?,?,?)');
  for (let fam = 1; fam <= 15; fam++) {
    insertPayment.run(1, fam, fam <= 12 ? 'paid' : 'pending', fam <= 12 ? '2026-10-15' : null);
    if (fam <= 10) insertPayment.run(2, fam, 'paid', '2026-11-15');
    else if (fam <= 13) insertPayment.run(2, fam, 'pending', null);
    else insertPayment.run(2, fam, 'overdue', null);
    insertPayment.run(3, fam, fam <= 3 ? 'paid' : 'pending', fam <= 3 ? '2026-12-09' : null);
    insertPayment.run(4, fam, fam <= 8 ? 'paid' : 'pending', fam <= 8 ? '2026-12-05' : null);
  }

  console.log('MiCuota: datos de ejemplo cargados.');
}

// Allow running standalone or as module
if (require.main === module) {
  const { getDb, initSchema } = require('./db');
  const db = getDb();
  initSchema(db);
  seedDb(db);
  db.close();
}

module.exports = { seedDb };

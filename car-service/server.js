const express = require('express');
const pool = require('./db');
require('dotenv').config();

const app = express();
app.use(express.json());
app.use(express.static('public'));

app.get('/api/customers', async (req, res) => {
  const result = await pool.query('SELECT * FROM customer ORDER BY customer_id DESC');
  res.json(result.rows);
});

app.post('/api/customers', async (req, res) => {
  const { name, phone, email } = req.body;
  const result = await pool.query(
    'INSERT INTO customer (name, phone, email) VALUES ($1,$2,$3) RETURNING *',
    [name, phone, email]
  );
  res.json(result.rows[0]);
});

app.get('/api/vehicles', async (req, res) => {
  const result = await pool.query(`
    SELECT v.*, c.name as customer_name
    FROM vehicle v JOIN customer c ON v.customer_id = c.customer_id
    ORDER BY v.vehicle_id DESC`);
  res.json(result.rows);
});

app.post('/api/vehicles', async (req, res) => {
  const { customer_id, make, model, year, license_plate } = req.body;
  const existing = await pool.query(
    'SELECT v.*, c.name as customer_name FROM vehicle v JOIN customer c ON v.customer_id = c.customer_id WHERE LOWER(v.license_plate) = LOWER($1)',
    [license_plate]
  );
  if (existing.rows.length > 0) {
    res.json({ ...existing.rows[0], already_exists: true });
  } else {
    const result = await pool.query(
      'INSERT INTO vehicle (customer_id,make,model,year,license_plate) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [customer_id, make, model, year, license_plate]
    );
    const vehicle = await pool.query(
      'SELECT v.*, c.name as customer_name FROM vehicle v JOIN customer c ON v.customer_id = c.customer_id WHERE v.vehicle_id = $1',
      [result.rows[0].vehicle_id]
    );
    res.json({ ...vehicle.rows[0], already_exists: false });
  }
});

app.get('/api/mechanics', async (req, res) => {
  const result = await pool.query('SELECT * FROM mechanic');
  res.json(result.rows);
});

app.get('/api/jobs', async (req, res) => {
  const result = await pool.query(`
    SELECT j.*, v.make, v.model, v.license_plate, m.name as mechanic_name
    FROM service_job j
    JOIN vehicle v ON j.vehicle_id = v.vehicle_id
    JOIN mechanic m ON j.mechanic_id = m.mechanic_id
    ORDER BY j.job_id DESC`);
  res.json(result.rows);
});

app.post('/api/jobs', async (req, res) => {
  const { vehicle_id, mechanic_id, description } = req.body;
  const result = await pool.query(
    'INSERT INTO service_job (vehicle_id,mechanic_id,description) VALUES ($1,$2,$3) RETURNING *',
    [vehicle_id, mechanic_id, description]
  );
  res.json(result.rows[0]);
});

app.patch('/api/jobs/:id/status', async (req, res) => {
  const { status } = req.body;
  const result = await pool.query(
    'UPDATE service_job SET status=$1 WHERE job_id=$2 RETURNING *',
    [status, req.params.id]
  );
  res.json(result.rows[0]);
});

app.get('/api/parts', async (req, res) => {
  const result = await pool.query('SELECT * FROM spare_part ORDER BY part_id DESC');
  res.json(result.rows);
});

app.post('/api/parts', async (req, res) => {
  const { name, quantity, unit_price, update_price } = req.body;
  const existing = await pool.query(
    'SELECT * FROM spare_part WHERE LOWER(name) = LOWER($1)',
    [name]
  );
  if (existing.rows.length > 0) {
    let updated;
    if (update_price) {
      updated = await pool.query(
        'UPDATE spare_part SET quantity = quantity + $1, unit_price = $2 WHERE LOWER(name) = LOWER($3) RETURNING *',
        [quantity, unit_price, name]
      );
    } else {
      updated = await pool.query(
        'UPDATE spare_part SET quantity = quantity + $1 WHERE LOWER(name) = LOWER($2) RETURNING *',
        [quantity, name]
      );
    }
    res.json({ ...updated.rows[0], refilled: true });
  } else {
    const result = await pool.query(
      'INSERT INTO spare_part (name,quantity,unit_price) VALUES ($1,$2,$3) RETURNING *',
      [name, quantity, unit_price]
    );
    res.json({ ...result.rows[0], refilled: false });
  }
});

app.get('/api/invoices', async (req, res) => {
  const result = await pool.query(`
    SELECT 
      i.*,
      j.description, j.status,
      v.make, v.model, v.year, v.license_plate,
      c.name as customer_name, c.phone as customer_phone, c.email as customer_email,
      m.name as mechanic_name, m.speciality
    FROM invoice i
    JOIN service_job j ON i.job_id = j.job_id
    JOIN vehicle v ON j.vehicle_id = v.vehicle_id
    JOIN customer c ON v.customer_id = c.customer_id
    JOIN mechanic m ON j.mechanic_id = m.mechanic_id
    ORDER BY i.invoice_id DESC
  `);
  res.json(result.rows);
});

app.post('/api/invoices', async (req, res) => {
  const { job_id, labour_cost, parts_cost } = req.body;
  const total = parseFloat(labour_cost) + parseFloat(parts_cost);
  const result = await pool.query(
    'INSERT INTO invoice (job_id,labour_cost,parts_cost,total) VALUES ($1,$2,$3,$4) RETURNING *',
    [job_id, labour_cost, parts_cost, total]
  );
  res.json(result.rows[0]);
});

app.get('/api/stats', async (req, res) => {
  const customers = await pool.query('SELECT COUNT(*) FROM customer');
  const jobs = await pool.query("SELECT COUNT(*) FROM service_job WHERE status != 'done'");
  const revenue = await pool.query('SELECT COALESCE(SUM(total),0) as total FROM invoice');
  const lowstock = await pool.query('SELECT COUNT(*) FROM spare_part WHERE quantity < 5');
  res.json({
    customers: customers.rows[0].count,
    active_jobs: jobs.rows[0].count,
    revenue: revenue.rows[0].total,
    low_stock: lowstock.rows[0].count
  });
});

app.get('/api/jobs/:id/parts', async (req, res) => {
  const result = await pool.query(`
    SELECT jp.*, sp.name, sp.unit_price,
           (jp.quantity_used * sp.unit_price) as subtotal
    FROM job_parts jp
    JOIN spare_part sp ON jp.part_id = sp.part_id
    WHERE jp.job_id = $1
  `, [req.params.id]);
  res.json(result.rows);
});

app.post('/api/jobs/:id/parts', async (req, res) => {
  const { part_id, quantity_used } = req.body;
  const job_id = req.params.id;
  await pool.query(
    'INSERT INTO job_parts (job_id, part_id, quantity_used) VALUES ($1,$2,$3)',
    [job_id, part_id, quantity_used]
  );
  await pool.query(
    'UPDATE spare_part SET quantity = quantity - $1 WHERE part_id = $2',
    [quantity_used, part_id]
  );
  res.json({ success: true });
});

app.post('/api/mechanics', async (req, res) => {
  const { name, speciality, phone, update_details } = req.body;
  const existing = await pool.query(
    'SELECT * FROM mechanic WHERE LOWER(name) = LOWER($1)', [name]
  );
  if (existing.rows.length > 0) {
    if (update_details) {
      const updated = await pool.query(
        'UPDATE mechanic SET speciality=$1, phone=$2 WHERE LOWER(name)=LOWER($3) RETURNING *',
        [speciality, phone, name]
      );
      res.json({ ...updated.rows[0], updated: true });
    } else {
      res.json({ ...existing.rows[0], cancelled: true });
    }
  } else {
    const result = await pool.query(
      'INSERT INTO mechanic (name,speciality,phone) VALUES ($1,$2,$3) RETURNING *',
      [name, speciality, phone]
    );
    res.json({ ...result.rows[0], updated: false });
  }
});

app.delete('/api/mechanics/:id', async (req, res) => {
  const id = req.params.id;
  const jobs = await pool.query(
    'SELECT COUNT(*) FROM service_job WHERE mechanic_id = $1', [id]
  );
  if (parseInt(jobs.rows[0].count) > 0) {
    return res.status(400).json({ error: 'Mechanic has existing jobs and cannot be deleted.' });
  }
  await pool.query('DELETE FROM mechanic WHERE mechanic_id = $1', [id]);
  res.json({ success: true });
});

app.get('/api/vehicles/:id/history', async (req, res) => {
  const result = await pool.query(`
    SELECT 
      j.job_id, j.description, j.status, j.created_at,
      m.name as mechanic_name, m.speciality,
      i.labour_cost, i.parts_cost, i.total,
      COALESCE(
        json_agg(
          json_build_object(
            'part', sp.name,
            'qty', jp.quantity_used,
            'price', sp.unit_price,
            'subtotal', jp.quantity_used * sp.unit_price
          )
        ) FILTER (WHERE sp.name IS NOT NULL), '[]'
      ) as parts_used
    FROM service_job j
    JOIN mechanic m ON j.mechanic_id = m.mechanic_id
    LEFT JOIN invoice i ON i.job_id = j.job_id
    LEFT JOIN job_parts jp ON jp.job_id = j.job_id
    LEFT JOIN spare_part sp ON sp.part_id = jp.part_id
    WHERE j.vehicle_id = $1
    GROUP BY j.job_id, m.name, m.speciality, i.labour_cost, i.parts_cost, i.total
    ORDER BY j.created_at DESC
  `, [req.params.id]);
  res.json(result.rows);
});

let ADMIN_USER = 'admin';
let ADMIN_PASS = 'autoserve123';

app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  if (username === ADMIN_USER && password === ADMIN_PASS) {
    res.json({ success: true, token: 'autoserve-admin-token' });
  } else {
    res.status(401).json({ success: false, message: 'Invalid username or password!' });
  }
});

app.post('/api/change-password', (req, res) => {
  const { current_password, new_username, new_password } = req.body;
  if (current_password !== ADMIN_PASS) {
    return res.status(401).json({ success: false, message: 'Current password is incorrect!' });
  }
  if (new_password.length < 6) {
    return res.status(400).json({ success: false, message: 'New password must be at least 6 characters!' });
  }
  ADMIN_USER = new_username || ADMIN_USER;
  ADMIN_PASS = new_password;
  res.json({ success: true, message: 'Credentials updated successfully!' });
});

app.listen(process.env.PORT, () => {
  console.log(`Server running on http://localhost:${process.env.PORT}`);
});
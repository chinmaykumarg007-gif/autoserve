const express = require('express');
const pool = require('./db');
const bcrypt = require('bcrypt');
const session = require('express-session');
require('dotenv').config();

const app = express();

app.use(session({
  name: 'autoserve-session',
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 2
  }
}));

app.use(express.json());
app.get('/', (req, res) => {
    res.redirect('/landing.html');
});
app.use(express.static('public'));
function requireAdmin(req, res, next) {
  if (req.session && req.session.adminId) {
    return next();
  }

  return res.status(401).json({
    success: false,
    message: 'Authentication required'
  });
}

app.get('/api/customers', requireAdmin, async (req, res) => {
  const result = await pool.query('SELECT * FROM customer ORDER BY customer_id DESC');
  res.json(result.rows);
});

app.post('/api/customers', requireAdmin, async (req, res) => {
  const { name, phone, email } = req.body;
  const result = await pool.query(
    'INSERT INTO customer (name, phone, email) VALUES ($1,$2,$3) RETURNING *',
    [name, phone, email]
  );
  res.json(result.rows[0]);
});

app.get('/api/vehicles', requireAdmin, async (req, res) => {
  const result = await pool.query(`
    SELECT v.*, c.name as customer_name
    FROM vehicle v JOIN customer c ON v.customer_id = c.customer_id
    ORDER BY v.vehicle_id DESC`);
  res.json(result.rows);
});

app.post('/api/vehicles', requireAdmin, async (req, res) => {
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

app.get('/api/mechanics', requireAdmin, async (req, res) => {
  const result = await pool.query('SELECT * FROM mechanic');
  res.json(result.rows);
});


app.patch('/api/mechanics/:id/availability', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { is_available } = req.body;

  if (typeof is_available !== 'boolean') {
    return res.status(400).json({
      message: 'Invalid availability value'
    });
  }

  try {
    const result = await pool.query(
      'UPDATE mechanic SET is_available = $1 WHERE mechanic_id = $2 RETURNING *',
      [is_available, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        message: 'Mechanic not found'
      });
    }

    res.json({
      message: 'Mechanic availability updated successfully',
      mechanic: result.rows[0]
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({
      message: 'Failed to update availability'
    });
  }
});


app.get('/api/jobs', requireAdmin, async (req, res) => {
  const result = await pool.query(`
    SELECT j.*, v.make, v.model, v.license_plate, m.name as mechanic_name
    FROM service_job j
    JOIN vehicle v ON j.vehicle_id = v.vehicle_id
    JOIN mechanic m ON j.mechanic_id = m.mechanic_id
    ORDER BY j.job_id DESC`);
  res.json(result.rows);
});


app.post('/api/jobs', requireAdmin, async (req, res) => {
    const { vehicle_id, description } = req.body;

    if (!vehicle_id || !description) {
        return res.status(400).json({
            message: "Vehicle ID and description are required"
        });
    }

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        // Find the available mechanic with the least active jobs
        const mechanicResult = await client.query(`
            SELECT
                m.mechanic_id,
                m.name,
                (
                    SELECT COUNT(*)
                    FROM service_job sj
                    WHERE sj.mechanic_id = m.mechanic_id
                    AND LOWER(COALESCE(sj.status, ''))
                        NOT IN ('completed', 'cancelled')
                ) AS active_jobs
            FROM mechanic m
            WHERE m.is_available = TRUE
            ORDER BY active_jobs ASC, m.mechanic_id ASC
            LIMIT 1
            FOR UPDATE OF m SKIP LOCKED
        `);

        const mechanic = mechanicResult.rows[0] || null;

        // Create the job with the selected mechanic
        const result = await client.query(`
            INSERT INTO service_job
            (vehicle_id, mechanic_id, description, status)
            VALUES ($1, $2, $3, 'Pending')
            RETURNING *
        `, [
            vehicle_id,
            mechanic ? mechanic.mechanic_id : null,
            description
        ]);

        await client.query('COMMIT');

        res.status(201).json({
            message: mechanic
                ? 'Mechanic assigned successfully!'
                : 'Job created, but no mechanic is available.',
            assigned_mechanic: mechanic ? mechanic.name : null,
            active_jobs_before_assignment: mechanic
                ? Number(mechanic.active_jobs)
                : null,
            job: result.rows[0]
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Job assignment error:', error);

        res.status(500).json({
            message: 'Failed to create service job'
        });
    } finally {
        client.release();
    }
});


app.patch('/api/jobs/:id/status', requireAdmin, async (req, res) => {
  const { status } = req.body;
  const result = await pool.query(
    'UPDATE service_job SET status=$1 WHERE job_id=$2 RETURNING *',
    [status, req.params.id]
  );
  res.json(result.rows[0]);
});

app.get('/api/parts', requireAdmin, async (req, res) => {
  const result = await pool.query('SELECT * FROM spare_part ORDER BY part_id DESC');
  res.json(result.rows);
});

app.post('/api/parts', requireAdmin, async (req, res) => {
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

app.get('/api/invoices', requireAdmin, async (req, res) => {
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

app.post('/api/invoices', requireAdmin, async (req, res) => {
  const { job_id, labour_cost, parts_cost } = req.body;
  const total = parseFloat(labour_cost) + parseFloat(parts_cost);
  const result = await pool.query(
    'INSERT INTO invoice (job_id,labour_cost,parts_cost,total) VALUES ($1,$2,$3,$4) RETURNING *',
    [job_id, labour_cost, parts_cost, total]
  );
  res.json(result.rows[0]);
});

app.get('/api/stats', requireAdmin, async (req, res) => {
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

app.get('/api/jobs/:id/parts', requireAdmin, async (req, res) => {
  const result = await pool.query(`
    SELECT jp.*, sp.name, sp.unit_price,
           (jp.quantity_used * sp.unit_price) as subtotal
    FROM job_parts jp
    JOIN spare_part sp ON jp.part_id = sp.part_id
    WHERE jp.job_id = $1
  `, [req.params.id]);
  res.json(result.rows);
});

app.post('/api/jobs/:id/parts', requireAdmin, async (req, res) => {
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

app.post('/api/mechanics', requireAdmin, async (req, res) => {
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

app.delete('/api/mechanics/:id', requireAdmin, async (req, res) => {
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

app.get('/api/vehicles/:id/history', requireAdmin, async (req, res) => {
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

const DEFAULT_ADMIN_USER = process.env.DEFAULT_ADMIN_USER || 'admin';


async function initializeAdmin() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS admin_user (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      username VARCHAR(100) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL
    )
  `);

  const result = await pool.query(
    'SELECT * FROM admin_user WHERE id = 1'
  );

  if (result.rows.length === 0) {
    const defaultPassword = process.env.DEFAULT_ADMIN_PASSWORD;

    if (!defaultPassword) {
      throw new Error('DEFAULT_ADMIN_PASSWORD is not configured');
    }

    const hash = await bcrypt.hash(defaultPassword, 12);

    await pool.query(
      'INSERT INTO admin_user (id, username, password_hash) VALUES (1, $1, $2)',
      [DEFAULT_ADMIN_USER, hash]
    );

    console.log('Default admin account created');
  }
}

app.get('/api/session', (req, res) => {
  if (req.session.adminId) {
    return res.json({
      authenticated: true,
      username: req.session.adminUsername
    });
  }

  res.status(401).json({
    authenticated: false
  });
});

app.post('/api/logout', (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      return res.status(500).json({
        success: false,
        message: 'Logout failed'
      });
    }

    res.clearCookie('autoserve-session');
    res.json({ success: true });
  });
});

app.post('/api/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    const result = await pool.query(
      'SELECT * FROM admin_user WHERE username = $1',
      [username]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({
        success: false,
        message: 'Invalid username or password!'
      });
    }

    const admin = result.rows[0];

    const valid = await bcrypt.compare(
      password,
      admin.password_hash
    );

    if (valid) {
  req.session.adminId = admin.id;
  req.session.adminUsername = admin.username;

  return res.json({
    success: true
  });
}

    res.status(401).json({
      success: false,
      message: 'Invalid username or password!'
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false });
  }
});

app.post('/api/change-password', requireAdmin, async (req, res) => {
  try {
    const { current_password, new_username, new_password } = req.body;

    const result = await pool.query(
      'SELECT * FROM admin_user WHERE id = 1'
    );

    const admin = result.rows[0];

    if (!admin || !(await bcrypt.compare(
      current_password,
      admin.password_hash
    ))) {
      return res.status(401).json({
        success: false,
        message: 'Current password is incorrect!'
      });
    }

    if (!new_password || new_password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 6 characters!'
      });
    }

    const updatedUsername =
      new_username?.trim() || admin.username;

    const newHash = await bcrypt.hash(new_password, 12);

    await pool.query(
      'UPDATE admin_user SET username = $1, password_hash = $2 WHERE id = 1',
      [updatedUsername, newHash]
    );

    res.json({
      success: true,
      message: 'Credentials updated successfully!'
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({
      success: false,
      message: 'Could not update credentials'
    });
  }
});

app.listen(process.env.PORT, async () => {
  try {
    await initializeAdmin();
    console.log(`Server running on http://localhost:${process.env.PORT}`);
  } catch (error) {
    console.error('Admin initialization failed:', error);
  }
});

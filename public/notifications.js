// Notification container
// Notification container
let container;
document.addEventListener('DOMContentLoaded', () => {
  container = document.createElement('div');
  container.id = 'notif-container';
  document.body.appendChild(container);
  setTimeout(checkNotifications, 1000);
});

let notifCount = 0;

function showNotif(title, msg, type = 'info', duration = 5000) {
  const icons = { warning: '⚠️', danger: '🔴', success: '✅', info: 'ℹ️' };
  const id = 'notif-' + Date.now();

  const el = document.createElement('div');
  el.className = `notif ${type}`;
  el.id = id;
  el.innerHTML = `
    <div class="notif-icon">${icons[type]}</div>
    <div class="notif-body">
      <div class="notif-title">${title}</div>
      <div class="notif-msg">${msg}</div>
    </div>
    <div class="notif-close" onclick="closeNotif('${id}')">✕</div>
  `;
  el.onclick = () => closeNotif(id);
  container.appendChild(el);

  notifCount++;
  updateBell();

  if (duration > 0) {
    setTimeout(() => closeNotif(id), duration);
  }
}

function closeNotif(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.style.animation = 'slideOutRight 0.3s ease forwards';
  setTimeout(() => el.remove(), 300);
  notifCount = Math.max(0, notifCount - 1);
  updateBell();
}

function updateBell() {
  const badge = document.getElementById('notif-badge');
  if (!badge) return;
  if (notifCount > 0) {
    badge.style.display = 'flex';
    badge.textContent = notifCount;
  } else {
    badge.style.display = 'none';
  }
}

async function checkNotifications() {
  try {
    // Check low stock parts
    const partsRes = await fetch('/api/parts');
    const parts = await partsRes.json();
    const lowStock = parts.filter(p => p.quantity <= 3 && p.quantity > 0);
    const outOfStock = parts.filter(p => p.quantity <= 0);

    outOfStock.forEach(p => {
      showNotif('Out of Stock!', `"${p.name}" is completely out of stock!`, 'danger', 8000);
    });

    lowStock.forEach(p => {
      showNotif('Low Stock Alert', `"${p.name}" has only ${p.quantity} left in stock.`, 'warning', 7000);
    });

    // Check pending jobs
    const jobsRes = await fetch('/api/jobs');
    const jobs = await jobsRes.json();
    const queued = jobs.filter(j => j.status === 'queued');
    const inProgress = jobs.filter(j => j.status === 'in-progress');

    if (queued.length > 0) {
      showNotif('Pending Jobs', `${queued.length} job${queued.length > 1 ? 's' : ''} waiting to be started.`, 'info', 6000);
    }

    if (inProgress.length > 0) {
      showNotif('Jobs In Progress', `${inProgress.length} job${inProgress.length > 1 ? 's' : ''} currently in progress.`, 'success', 6000);
    }

  } catch (err) {
    console.log('Notification check failed:', err);
  }
}


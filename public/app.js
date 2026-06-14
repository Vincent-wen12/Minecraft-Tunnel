// ========== API Helper ==========

const api = {
  async get(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error((await res.json()).error || 'Request failed');
    return res.json();
  },
  async post(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error((await res.json()).error || 'Request failed');
    return res.json();
  },
  async del(url) {
    const res = await fetch(url, { method: 'DELETE' });
    if (!res.ok) throw new Error((await res.json()).error || 'Request failed');
    return res.json();
  },
};

// ========== Toast ==========

function showToast(message, type = 'info') {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  document.body.appendChild(toast);

  requestAnimationFrame(() => toast.classList.add('show'));

  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

// ========== Copy to clipboard ==========

function copyToClipboard(text) {
  if (navigator.clipboard) {
    navigator.clipboard.writeText(text).then(() => {
      showToast('已复制到剪贴板', 'success');
    }).catch(() => {
      fallbackCopy(text);
    });
  } else {
    fallbackCopy(text);
  }
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  document.body.removeChild(ta);
  showToast('已复制到剪贴板', 'success');
}

// ========== Tunnel List Rendering ==========

function renderTunnels(tunnels, serverIp) {
  const list = document.getElementById('tunnel-list');

  if (tunnels.length === 0) {
    list.innerHTML = '<div class="empty-state">暂无隧道，请先创建一个</div>';
    return;
  }

  list.innerHTML = tunnels.map(tunnel => {
    const addr = `${serverIp}:${tunnel.bindPort}`;
    const statusClass = tunnel.status === 'running' ? 'running' : tunnel.status === 'error' ? 'error' : 'stopped';
    const statusText = tunnel.status === 'running' ? '运行中' : tunnel.status === 'error' ? '错误' : '已停止';

    const actionBtn = tunnel.status === 'running'
      ? `<button class="btn btn-sm btn-warning" onclick="stopTunnel(${tunnel.id})">停止</button>`
      : `<button class="btn btn-sm btn-success" onclick="startTunnel(${tunnel.id})">启动</button>`;

    return `
      <div class="tunnel-item">
        <div class="tunnel-info">
          <div class="tunnel-name">
            ${escapeHtml(tunnel.name)}
            <span class="tunnel-status ${statusClass}">${statusText}</span>
          </div>
          <div class="tunnel-detail">
            ${escapeHtml(tunnel.targetHost)}:${tunnel.targetPort}
            &nbsp;→&nbsp;
            端口 ${tunnel.bindPort}
          </div>
          ${tunnel.status === 'running'
            ? `<div class="tunnel-address">
                ${addr}
                <button class="copy-btn" onclick="copyToClipboard('${addr}')">📋 复制</button>
               </div>`
            : ''}
        </div>
        <div class="tunnel-actions">
          ${actionBtn}
          <button class="btn btn-sm btn-danger" onclick="deleteTunnel(${tunnel.id})">删除</button>
        </div>
      </div>
    `;
  }).join('');
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// ========== API Actions ==========

async function loadTunnels() {
  try {
    const data = await api.get('/api/tunnels');
    const info = await api.get('/api/server-info');
    const serverIp = info.localIp;

    document.getElementById('server-ip').textContent = serverIp;
    document.getElementById('web-port').textContent = info.webPort;

    renderTunnels(data.tunnels, serverIp);
  } catch (err) {
    showToast('加载隧道列表失败: ' + err.message, 'error');
  }
}

async function startTunnel(id) {
  try {
    await api.post(`/api/tunnels/${id}/start`);
    showToast('隧道已启动', 'success');
    loadTunnels();
  } catch (err) {
    showToast('启动失败: ' + err.message, 'error');
  }
}

async function stopTunnel(id) {
  try {
    await api.post(`/api/tunnels/${id}/stop`);
    showToast('隧道已停止', 'info');
    loadTunnels();
  } catch (err) {
    showToast('停止失败: ' + err.message, 'error');
  }
}

async function deleteTunnel(id) {
  if (!confirm('确定要删除这个隧道吗？')) return;
  try {
    await api.del(`/api/tunnels/${id}`);
    showToast('隧道已删除', 'info');
    loadTunnels();
  } catch (err) {
    showToast('删除失败: ' + err.message, 'error');
  }
}

// ========== Form Submit ==========

document.getElementById('tunnel-form').addEventListener('submit', async (e) => {
  e.preventDefault();

  const formData = {
    name: document.getElementById('name').value.trim(),
    targetHost: document.getElementById('targetHost').value.trim(),
    targetPort: parseInt(document.getElementById('targetPort').value),
    bindPort: parseInt(document.getElementById('bindPort').value),
  };

  if (!formData.name || !formData.targetHost || !formData.targetPort || !formData.bindPort) {
    showToast('请填写所有字段', 'error');
    return;
  }

  try {
    await api.post('/api/tunnels', formData);
    showToast('隧道创建成功', 'success');
    document.getElementById('tunnel-form').reset();
    loadTunnels();
  } catch (err) {
    showToast('创建失败: ' + err.message, 'error');
  }
});

// ========== Auto Refresh ==========

loadTunnels();
// Auto-refresh every 10 seconds
setInterval(loadTunnels, 10000);
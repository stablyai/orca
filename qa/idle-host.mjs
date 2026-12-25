// #80009: a panel left open must not keep an idle WSL host running; a click must start it again. Quiet time shortened to 90 s
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { spawnSync } from 'node:child_process'
const { step, log, js, guest, sleep } = q, ENV = { ORCA_WSL_MOVE_AUTO: '0', ORCA_E2E_ORCAD_IDLE_TIMEOUT_MS: '90000' }
const as = (u, s, ms = 60000) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', u, '--', 'bash', '-s'], { input: s + '\n', encoding: 'utf8', timeout: ms, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() + (r.error ? ` [${r.error.code}]` : '') }
const root = (s, ms) => as('root', s, ms), short = (x, n = 1200) => JSON.stringify(x)?.slice(0, n)
// the server is the node process of orcad; asked only while the distro runs
const server = () => q.running().includes('qarun') ? root(`for x in $(pgrep -f '[o]rcad'); do [ "$(cat /proc/$x/comm 2>/dev/null)" = MainThread ] && ! grep -qa relay /proc/$x/cmdline && echo $x; done`).replace(/\s+/g, ' ') || 'no server' : 'distro stopped'
const state = () => js(`return [(await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.state,x.detail]),document.visibilityState]`).catch(String)
const seen = (re) => js(`const b=document.body.innerText;const pop=[...document.querySelectorAll('[role=dialog],[data-radix-popper-content-wrapper]')].filter(e=>e.offsetParent||e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,500));return {lines:[...new Set(b.split('\\n').map(x=>x.trim()).filter(x=>new RegExp(A.re,'i').test(x)))].slice(0,10),pop}`, { re }).catch(String)
const RE = '4567|No ports|Scanning|stopped while|asleep|unavailable|could.?n.t reach|resources are unknown|Workspace host unknown'
const watch = async (t, ms, stop = () => false) => { const t0 = Date.now(); let last = '', v; do { v = [server(), await state(), await seen(RE)]; const s = short(v); if (s !== last) { log(`${t} +${Math.round((Date.now() - t0) / 1000)} s ${s}`); last = s } if (stop(v)) return v; await sleep(4000) } while (Date.now() - t0 < ms); return v }
const gone = (v) => v[0] === 'no server' || v[0] === 'distro stopped'
const why = () => root(`ps -eo pid,user,tty,comm,args | grep -vE 'ps -eo|grep' | cut -c1-150 | tail -25; ss -Htnp state established | cut -c1-160 | head -12`)
const noTerminals = () => root(`pkill -KILL -f shell-ready/bash/rcfile; sleep 3; pgrep -fa shell-ready | head; echo ended`)
// a live terminal is use of the host, so a file tab takes its place on screen
const fileTab = () => js(`const id=g().activeWorktreeId,w=Object.values(g().worktreesByRepo).flat().find(w=>w.id===id);if(!(g().tabsByWorktree[id]||[]).length)return 'none';await g().openFile({filePath:w.path+'/a.txt',relativePath:'a.txt',worktreeId:id,language:'plaintext',mode:'edit'});await zz(2000);for(const t of [...(g().tabsByWorktree[id]||[])])g().closeTab(t.id);await zz(3000);return [g().activeWorktreeId===id,(g().unifiedTabsByWorktree[id]||[]).map(t=>t.contentType)]`).catch(String)
async function idle(t) { log('tabs left ' + short(await fileTab())); log(`${t}: terminals ${noTerminals()}`); const t0 = Date.now(), v = await watch(t, 420000, gone), ok = gone(v); log(ok ? `RESULT ${t}: the host stopped after ${Math.round((Date.now() - t0) / 1000)} s` : `RESULT ${t}: the host did NOT stop in 7 minutes\n${why()}`); return ok }
async function stays(t, ms = 300000) { const v = await watch(t + ', left alone', ms, (v) => !gone(v)); log(`RESULT ${t}, left alone ${ms / 1000} s: ${gone(v) ? 'stayed stopped' : 'STARTED BY ITSELF'}`); return gone(v) }
// every new server is frozen for 35 s, so the panel's 30 s timer runs while it starts
const slow = (on) => root(on ? `cat > /root/slow.sh <<'X'\nold=" $(pgrep -f '[o]rcad' | tr '\\n' ' ')"\nwhile true; do for x in $(pgrep -f '[o]rcad'); do case "$old" in *" $x "*) continue;; esac; [ "$(cat /proc/$x/comm 2>/dev/null)" = MainThread ] || continue; old="$old$x "; kill -STOP $x; echo "$(date +%T) frozen $x" >> /root/slow.log; (sleep 35; kill -CONT $x; echo "$(date +%T) released $x" >> /root/slow.log) & done; sleep 0.2; done\nX\nrm -f /root/slow.log; setsid nohup bash /root/slow.sh > /dev/null 2>&1 < /dev/null & sleep 1; pgrep -f slow.sh` : `pkill -f /root/slow.sh; cat /root/slow.log`)
const side = (tab) => js(`g().setRightSidebarOpen(true);g().setRightSidebarTab(A.tab);await zz(300);return [g().rightSidebarOpen,g().rightSidebarTab]`, { tab })
const refresh = () => q.click(q.rect(`[...document.querySelectorAll('button[aria-label="Refresh Ports"]')].find(e=>e.offsetParent)`))
async function ports(t) {
  log('panel ' + short(await side('ports'))); await sleep(12000); log('panel shows ' + short(await seen(RE))); await q.shot(t + '-open'); if (!await idle(t + ' panel open')) return
  await q.shot(t + '-stopped'); await stays(t + ' panel open')
  log('other tab ' + short(await side('explorer'))); await sleep(8000); log('after leaving the panel: server ' + server()); log('slow start on, watcher ' + slow(true)); log('open the panel again ' + short(await side('ports')))
  const v = await watch(t + ' opened again, slow start', 330000); log('slow start: ' + slow(false)); log(`RESULT ${t} opened again, after 5.5 minutes ${short(v)}`); await q.shot(t + '-again')
  if (gone([server()])) { log('press Refresh ' + await refresh()); log(`RESULT ${t} Refresh on the stopped host ${short(await watch(t + ' refresh', 90000, (v) => !gone(v) && /4567/.test(JSON.stringify(v[2]))))}`); await q.shot(t + '-refresh') }
}
export const cases = {
  // no panel open: how long the host stays up by itself
  async base() { await idle('no panel'); await stays('no panel', 120000) },
  async resources() { log('tabs left ' + short(await fileTab())); await js(`g().setUsageMachine('runtime:wsl%3Aqarun');await zz(800);return 1`); log('open resources ' + await q.click(q.rect(`document.querySelector('[data-resource-manager-trigger]')`))); await sleep(8000); const s = await seen('qarun|Memory|CPU'); log('resources shows ' + short(s)); await q.shot('resources-open'); if (!s.pop?.length) return log('SETUP: the resources panel did not open, case not run'); const ok = await idle('resources panel open'); log('still open ' + short(await seen('unknown|reach|CPU'))); await q.shot('resources-stopped'); if (ok) await stays('resources panel open'); log('Refresh ' + await q.click(q.rect(`[...document.querySelectorAll('[data-radix-popper-content-wrapper] button')].find(b=>/refresh/i.test(b.getAttribute('aria-label')||b.innerText))`))); await watch('resources refresh', 60000, () => false); log('after Refresh ' + short(await seen('unknown|reach|CPU|Memory'))); await q.shot('resources-refresh'); await q.esc() },
  // the ordinary Ports panel of a workspace on the host itself
  async ports() { await ports('ports') },
  // a workspace on an SSH host reached through the WSL host. The SSH host is an sshd inside the same distro, a stand-in for another computer
  async portsssh(w) {
    log('sshd ' + root(`export DEBIAN_FRONTEND=noninteractive; command -v sshd >/dev/null || [ -x /usr/sbin/sshd ] || { apt-get update -qq; apt-get install -y -qq openssh-server; } 2>&1 | tail -2; mkdir -p /run/sshd; su - u -c 'mkdir -p ~/.ssh; [ -f ~/.ssh/qa ] || ssh-keygen -q -t ed25519 -N "" -f ~/.ssh/qa; cat ~/.ssh/qa.pub > ~/.ssh/authorized_keys; chmod 700 ~/.ssh; chmod 600 ~/.ssh/*'; pgrep -f 'sshd.*2222' >/dev/null || /usr/sbin/sshd -p 2222; sleep 1; su - u -c 'ssh-keyscan -p 2222 127.0.0.1 > ~/.ssh/known_hosts 2>/dev/null; ssh -p 2222 -i ~/.ssh/qa -o BatchMode=yes u@127.0.0.1 echo ssh-works'`, 240000))
    const call = (method, params, timeoutMs = 90000) => js(`return await window.api.runtimeEnvironments.call({selector:'wsl:qarun',method:A.m,params:A.p,timeoutMs:A.t}).catch(String)`, { m: method, p: params, t: timeoutMs })
    const a = await call('ssh.addTarget', { target: { label: 'box', host: '127.0.0.1', port: 2222, username: 'u', identityFile: '/home/u/.ssh/qa' } }); log('ssh host added ' + short(a)); const id = a?.result?.target?.id; if (!id) return log('SETUP: no SSH host on the WSL host, case not run')
    log('connect ' + short(await call('ssh.connect', { targetId: id }, 180000))); const r = await call('repo.addRemote', { connectionId: id, remotePath: `/home/u/${w}/ok`, kind: 'git' }, 120000); log('project on it ' + short(r)); if (!r?.result?.repo) return log('SETUP: no project on the SSH host, case not run')
    let o; for (let i = 0; i < 20; i++) { o = await js(`await g().fetchRepos?.();for(const r of g().repos)if(/\\/ok$/.test(r.path))await g().fetchWorktrees(r.id);await zz(1500);const x=Object.values(g().worktreesByRepo).flat().find(x=>x.path.endsWith('/'+A.w+'/ok'));if(!x)return Object.values(g().worktreesByRepo).flat().map(x=>x.path);g().setActiveView('terminal');g().setActiveWorktree(x.id,x.hostId);await zz(5000);return {open:x.id,host:x.hostId||g().repos.find(r=>x.id.startsWith(r.id))?.executionHostId}`, { w }).catch(String); if (o?.open) break; await sleep(2000) }
    log('workspace on it ' + short(o)); if (!o?.open) return log('SETUP: the workspace on the SSH host does not open, case not run'); await ports('ssh ports')
  }
}
export async function run(...names) {
  app(); for (const n of names) { const w = 'i' + Date.now().toString(36).slice(-4); log(`##### ${n}`); try {
    q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); await step('start app', () => q.startApp('ih' + w, ENV)); await step('settings', q.basics); await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw` })); await step('add host', () => q.addHost('qarun'), 300); await step('move', () => q.moveAll('qarun'), 500); await q.leaveSettings()
    log('listener ' + as('u', `cd ~/${w}/cw && pkill -f 'http.server 4567'; setsid nohup python3 -m http.server 4567 > /dev/null 2>&1 < /dev/null & sleep 2; ss -Htln 'sport = :4567'`)); log('workspace ' + short(await js(`const w=Object.values(g().worktreesByRepo).flat().find(x=>x.path==='/home/u/'+A.w+'/cw');if(!w)return null;g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(5000);return g().activeWorktreeId`, { w })))
    await cases[n](w) } catch (e) { log(`CASE ${n} THREW ${e.stack}`) } finally { slow(false); try { await q.killApp() } catch {} } } process.exit(0)
}

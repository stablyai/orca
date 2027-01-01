// #101768: a second project of a group moves after the group was changed on one side. Published v1.4.329 and an installer of the PR (version 1.4.330). Synthetic projects
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { openIt } from './drafts.mjs'
import { begin, U, L, off, verdict, openDialog, start as pressMove, dlg, settled } from './mv.mjs'
import { terminal } from './bridge-drop.mjs'
const { log, js, sleep, step } = q, D = 'qarun', ENV = 'wsl:' + D, J = (x, n = 3000) => (typeof x === 'string' ? x : JSON.stringify(x) ?? 'undefined').slice(0, n), OLD = '1.4.329', NEW = '1.4.330', SHA = 'd32783af748fe1896e5c4ca9efdae673eba5355b0dde0354b4c698478a0667ef', HOSTS = 'C:\\Windows\\System32\\drivers\\etc\\hosts'
const CODE = /orcad_migration_project_group_id_conflict/, inD = (user, c) => q.wsl('-d', D, '-u', user, '-e', 'bash', '-c', `echo ${Buffer.from(c).toString('base64')}|base64 -d|bash 2>&1`)
const file = (v) => join(q.tmp, `orca-${v}.exe`); let P = null, tag = null, w = null
function installers(old) {
  if (old) { log('download ' + q.sh('curl.exe', ['-fsSL', '--retry', '3', '-o', file(OLD), `https://github.com/stablyai/orca/releases/download/v${OLD}/orca-windows-setup.exe`], 600000)); const h = q.ps(`(Get-FileHash '${file(OLD)}').Hash`).trim().toLowerCase(); if (h !== SHA) throw new Error('SETUP: other file ' + h) }
  const own = join(process.env.GITHUB_WORKSPACE, 'dist', 'win-unpacked', 'orca-windows-setup.exe'); if (!existsSync(own)) throw new Error('SETUP: no installer of the PR'); copyFileSync(own, file(NEW))
  writeFileSync(HOSTS, readFileSync(HOSTS, 'utf8') + '\r\n' + ['github.com', 'api.github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'www.onorca.dev', 'onorca.dev'].map((n) => '0.0.0.0 ' + n).join('\r\n') + '\r\n'); q.sh('ipconfig', ['/flushdns'])
}
const version = async (want) => { const v = await q.mainJs(`const {app}=require('electron');return [app.isPackaged,app.getVersion()]`); log('APP VERSION ' + J(v)); if (!v[0] || v[1] !== want) throw new Error('SETUP: other app version ' + J(v)) }
/** which server runs in the distro: the folder name carries its version and hash */
const server = () => inD('root', `for p in $(pgrep -f '[o]rcad'); do s=$(cut -d' ' -f22 /proc/$p/stat 2>/dev/null); v=$( (readlink /proc/$p/exe; tr '\\0' ' ' < /proc/$p/cmdline) 2>/dev/null | grep -oE 'orcad-[0-9][0-9A-Za-z.+_-]*' | head -1); [ -n "$v" ] && echo "$p $s $v"; done | sort -u`).split('\n').map((x) => x.trim()).filter((x) => /orcad-/.test(x))
/** helpers of a connection come and go; the server itself keeps pid and start, and every one has the same version */
const sameServer = (a, b) => a.length > 1 && b.length > 1 && a.filter((x) => b.includes(x)).length >= 2 && new Set([...a, ...b].map((x) => x.split(' ')[2])).size === 1
const host = async () => (await js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses())`).catch(() => []))?.find?.((h) => h.distro === D) ?? null
const ready = async (s = 120) => { let h; for (let i = 0; i < s; i++) { h = await host(); if (h?.state === 'ready') break; await sleep(1000) } return h }
/** every copy of the groups, every project with its group, and the sidebar from top to bottom */
async function see(t) {
  await q.mainJs(`const w=require('electron').BrowserWindow.getAllWindows()[0];w.setContentSize(1280,1150);return w.getContentSize()`).catch(String); await js(`g().setGroupBy('repo');g().setProjectOrderBy?.('manual');await zz(2500);return 1`).catch(String)
  const x = await js(`const slim=(h)=>(p)=>({at:h,id:p.id.slice(0,8),name:p.name,order:p.tabOrder??null,parent:p.parentGroupId??null,collapsed:p.isCollapsed??null,updated:p.updatedAt??null});
const local=(await window.api.projectGroups.list()).map(slim('PC'));let on=[];try{const r=await window.api.runtimeEnvironments.call({selector:A.e,method:'projectGroup.list',params:undefined,timeoutMs:20000});on=(r?.result?.groups??r?.groups??[]).map(slim('host'))}catch(e){on=[String(e.message).slice(0,100)]}
const side=[...document.querySelectorAll('[data-worktree-sticky-header]')].filter(e=>e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect(),b=e.querySelector('button[aria-label^="Group actions for"]'),d=e.querySelector('[data-project-group-header-id]');return {y:Math.round(r.y),x:Math.round(r.x),h:Math.round(r.height),group:b?b.getAttribute('aria-label').replace('Group actions for ',''):g().projectGroups.find(p=>(e.dataset.worktreeVirtualRowKey||'').includes(p.id))?.name??null,key:e.dataset.worktreeVirtualRowKey?.slice(0,60),drag:!!d?.hasAttribute('data-project-group-header-drag-handle'),text:e.innerText.replace(/\\s*\\n+\\s*/g,' ').slice(0,60),host:e.querySelector('[role=group],[role=button]')?.getAttribute('aria-label')??null}}).sort((a,b)=>a.y-b.y);
return {groups:[...local,...on],shown:g().projectGroups.map(p=>[p.id.slice(0,8),p.name,p.executionHostId??'local']),repos:g().repos.map(r=>({id:r.id.slice(0,8),name:r.displayName,path:r.path,at:r.executionHostId||'local',group:r.projectGroupId?.slice(0,8)??null})),side,by:[g().groupBy,g().projectOrderBy]}`, { e: ENV }).catch((e) => ({ error: String(e) }))
  log(`SEE ${t}\n  groups ${J(x?.groups)}\n  store ${J(x?.shown)}\n  projects ${J(x?.repos)}\n  sidebar (${x?.by}) ${J(x?.side)}`); await q.shot(t.replace(/\W+/g, '-')); return x
}
const back = async () => { await q.leaveSettings().catch(() => ''); await q.esc().catch(() => ''); await js(`for(const b of document.querySelectorAll('[data-sonner-toast] [data-close-button]'))b.click();g().setActiveView('terminal');await zz(2000);return 1`).catch(() => '') }
const sec = (s, name) => { const i = s.side.findIndex((r) => !r.group && new RegExp(`\\b${name}\\b`).test(r.text)); for (let k = i; k >= 0; k--) if (s.side[k].group) return s.side[k]; return null }
/** the group that the user sees: one header, with these projects under it */
function grouped(t, s, names, name) {
  const r = names.map((n) => s.repos?.find((x) => x.name === n)), ids = new Set(r.map((x) => x?.group)), heads = (s.side ?? []).filter((x) => x.group && x.group !== 'Other'), under = names.map((n) => sec(s, n)?.y ?? null)
  verdict(`${t}: ${names.join(' and ')} are in one group by their data`, r.every(Boolean) && ids.size === 1 && !ids.has(null), r); verdict(`${t}: one group header on screen, with both under it`, heads.length === 1 && under.every((y) => y !== null && y === heads[0].y), { heads, under }); if (name) log(`REPORT ${t}: group name on screen "${heads[0]?.text}", wanted by the user "${name}"`)
}
/** PC projects: alpha and beta in "Work", gamma in "Other" */
async function projects(extra) {
  const made = await js(`const o=[];for(const p of A.l){const r=await g().addRepoPath(p,'git');if(!r){o.push('NO REPO');continue}await zz(1500);await g().fetchWorktrees(r.id).catch(()=>{});o.push([r.id,r.displayName])}
for(const n of ['Work','Other'])await g().createProjectGroup(n,'local');await zz(1500);const G=n=>g().projectGroups.find(x=>x.name===n).id;for(const [id,name] of o)await g().moveProjectToGroup(g().repos.find(r=>r.id===id),G(name==='gamma'?'Other':'Work'));await zz(3000);return o`, { l: extra }); log('made ' + J(made))
}
/** moves only these projects, chosen with the mouse in the dialog */
async function move(names, t) {
  let d = await openDialog(D); if (!d) throw new Error('SETUP: no move dialog'); for (const [i, r] of d.rows.entries()) { const want = names.some((n) => new RegExp(`\\b${n}\\b`).test(r[0] ?? '')); if ((r[1] === 'true') !== want) { log(`row ${J(r[0])} -> ${want} ` + await q.click(q.rect(`[...([...document.querySelectorAll('[role=dialog]')].find(x=>/Move project|Move .* to the/.test(x.innerText)))?.querySelectorAll('[role=checkbox]')||[]][${i}]`))); await sleep(1200) } }
  d = await settled(); const chosen = d?.rows.filter((r) => r[1] === 'true').map((r) => r[0]); log(`CHOSEN ${J(chosen)}`); await q.shot(`${t}-dialog`.replace(/\W+/g, '-')); if (chosen?.length !== names.length) throw new Error('SETUP: other choice ' + J(chosen))
  const logs = () => readdirSync(q.out).filter((f) => /^app-.*\.log$/.test(f)).map((f) => readFileSync(join(q.out, f), 'utf8')).join('\n'), c0 = (logs().match(new RegExp(CODE, 'g')) ?? []).length
  const r = await pressMove(); await q.shot(`${t}-result`.replace(/\W+/g, '-')); const text = J(r.shown, 6000), code = CODE.test(text); log(`RESULT ${t}: ${text}; code on screen ${code}, in the app's log ${(logs().match(new RegExp(CODE, 'g')) ?? []).length - c0} times`); await sleep(4000); if (await dlg()) await q.esc(); await back(); await ready(); await sleep(8000); return { text, code }
}
const movedTo = (s, name) => { const r = s.repos?.find((x) => x.name === name); return r?.at !== 'local' && r?.path === L(w, name) }
/** the header menu, as a user: Rename group */
async function rename(name, near) {
  const s = await see('before the rename'), h = sec(s, near); if (!h) throw new Error('SETUP: no group header above ' + near); const find = `[...document.querySelectorAll('[data-worktree-sticky-header]')].find(e=>Math.round(e.getBoundingClientRect().y)===${h.y})`
  log('hover ' + await q.hover(q.rect(find))); await sleep(700); log('actions ' + await q.click(q.rect(`${find}?.querySelector('button[aria-label^="Group actions"]')`))); await sleep(1500); log('Rename group ' + await q.click(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>/^Rename group$/.test(e.innerText.trim()))`))); await sleep(1500)
  log('input ' + await js(`const i=document.querySelector('[role=dialog] form input');if(!i)return null;i.focus();i.select();return i.value`)); await q.type(name); await q.shot('rename-dialog'); log('save ' + await q.click(q.rect(`document.querySelector('[role=dialog] form button[type=submit]')`))); await sleep(4000); const a = await see('after the rename'); if (!a.groups.some((x) => x.name === name)) throw new Error('SETUP: the group was not renamed'); differ('rename', a); return a
}
const differ = (t, s) => { const c = s.groups.filter((x) => x.id === s.repos.find((r) => r.name === 'beta')?.group), same = c.length === 2 && ['name', 'order', 'updated', 'collapsed'].every((k) => c[0][k] === c[1][k]); verdict(`set-up: after the ${t} the PC's and the host's copy of the group differ`, c.length === 2 && !same ? true : null, c); return !same }
/** drags the header of beta's group past the other group */
async function drag() {
  await js(`const b=[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&b.innerText.trim()==='Not now');b?.click();await zz(1500);return 1`); const s = await see('before the drag'), a = sec(s, 'beta'), o = sec(s, 'gamma'); if (!a || !o || a.y === o.y) throw new Error('SETUP: no two group headers'); const down = o.y > a.y, x = a.x + 60, y0 = a.y + a.h - 14, last = Math.max(...s.side.map((r) => r.y)), y1 = down ? last + 80 : Math.max(o.y - 6, 4), k = await q.win(), m = (type, y, b) => k.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: b, clickCount: type === 'mouseMoved' ? 0 : 1 })
  log(`drag ${J(a)} past ${J(o)}: ${y0} -> ${y1}`); await m('mouseMoved', y0, 0); await m('mousePressed', y0, 1); for (let i = 1; i <= 25; i++) { await m('mouseMoved', Math.round(y0 + (y1 - y0) * i / 25), 1); await sleep(40) } await sleep(600); await q.shot('dragging'); await m('mouseReleased', y1, 0); k.close(); await sleep(5000)
  const b = await see('after the drag'), A = sec(b, 'beta'), O = sec(b, 'gamma'); verdict('set-up: the group is at another place', A && O && (A.y < O.y) !== (a.y < o.y) ? true : null, [[a.y, o.y], [A?.y, O?.y]]); differ('drag', b); return b
}
/** the folder in which a terminal of this project really is */
async function folder(t, name) { await back(); log('open ' + J(await openIt(L(w, name)), 300)); await sleep(3000); await terminal(); await q.type(`pwd > ~/${w}/pwd-${name}`); const k = await q.win(); await k.press('Enter', 13); k.close(); await sleep(3000); const p = inD('u', `cat ~/${w}/pwd-${name}; rm -f ~/${w}/pwd-${name}`).trim(); await q.shot(`${t}-terminal-${name}`.replace(/\W+/g, '-')); verdict(`${t}: the terminal of ${name} is in its folder`, p === L(w, name), p) }
async function setup(v, extra = ['alpha', 'beta', 'gamma']) {
  const { noUsage } = await import('./no-usage.mjs'); P = await import('./packaged.mjs'); noUsage(); q.hold(D); installers(v === OLD); tag = 'gm' + Date.now().toString(36).slice(-4); w = 'm' + tag.slice(-4); P.installAs(v, false); await begin(tag, w, ['alpha', 'beta', 'gamma']); await version(v); await globalThis.PK.welcome()
  const l = extra.filter((n) => n !== 'delta').map((n) => U(w, n)); if (extra.includes('delta')) { const d = join(q.tmp, 'win-' + w, 'delta'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'a.txt'), 'delta\n'); log('C: project ' + [['init', '-q', '-b', 'main'], ['add', '-A'], ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'base'], ['log', '--oneline']].map((a) => q.sh('git', ['-C', d, ...a])).join(' ; ')); l.push(d) }
  await projects(l); log('host ' + J(await q.addHost(D), 600)); await back(); await see('set-up'); log('SERVER ' + J(server()))
}
async function second(t, want) {
  const r = await move(['beta'], t), s = await see(t); if (want === 'refused') { verdict(`${t}: nothing was moved`, /Nothing was moved/i.test(r.text) && !movedTo(s, 'beta'), r.text.slice(0, 500)); verdict(`${t}: the reason is the group conflict`, r.code, r.text.slice(0, 500)) } else { verdict(`${t}: beta moves`, movedTo(s, 'beta') && !/Nothing was moved/i.test(r.text), r.text.slice(0, 400)); grouped(t, s, ['alpha', 'beta'], want); verdict(`${t}: gamma stays on the PC in its own group`, s.repos.find((x) => x.name === 'gamma')?.at === 'local' && sec(s, 'gamma')?.text.startsWith('Other'), sec(s, 'gamma')) } return s
}
const first = async () => { await move(['alpha'], 'move alpha'); const s = await see('alpha moved'); if (!movedTo(s, 'alpha') || movedTo(s, 'beta')) throw new Error('SETUP: alpha alone was not moved'); log('REPORT group headers after the first move: ' + J(s.side.filter((x) => x.group))); return s }
async function restarted() {
  await folder('before the restart', 'alpha'); await folder('before the restart', 'beta'); const old = server(); await step('quit', () => q.quitApp()); log('distro stopped ' + J(await q.stopDistro(D))); q.hold(D); await step('start', () => q.startApp(tag, off)); await version(NEW); const h = await ready(180); await sleep(15000); await back(); verdict('5 set-up: app and server are new, host ready', h?.state === 'ready' && server().length && !server().some((x) => old.includes(x)) ? true : null, { old, now: server(), state: h?.state }); const s = await see('5 after the restart'); verdict('5: both projects are on the host', movedTo(s, 'alpha') && movedTo(s, 'beta'), s.repos); grouped('5', s, ['alpha', 'beta'], 'Work 2'); await folder('5', 'alpha'); await folder('5', 'beta')
}
const CASES = {
  async renameNew() { await setup(NEW); await first(); await rename('Work 2', 'beta'); await second('1', 'Work 2'); await restarted() },
  async dragNew() { await setup(NEW); await first(); await drag(); await second('2', 'Work') },
  async oldHost() {
    await setup(OLD); await first(); await folder('3 before the update', 'alpha'); const a = server(); await step('quit', () => q.quitApp()); await sleep(5000); P.installAs(NEW, true); await step('start', () => q.startApp(tag, off)); await version(NEW); await ready(180); await sleep(40000); await back(); const h = await host(), b = server(), same = sameServer(a, b); log('HOST ' + J(h)); verdict('3 set-up: the new app runs against the server of v1.4.329', same && !!h?.deferredUpdate && !b.some((x) => x.includes(h.deferredUpdate.candidateVersion)) ? true : null, { before: a, now: b, newer: h?.deferredUpdate?.candidateVersion, why: h?.deferredUpdate?.code })
    await rename('Work 2', 'beta'); const c = server(); await second('3', 'Work 2'); const d = server(); verdict('3: the server was still the one of v1.4.329 during the move', sameServer(a, c) && sameServer(a, d) ? true : null, { right_before: c, after: d }); await folder('3', 'alpha'); await folder('3', 'beta')
  },
  async control() { await setup(OLD); await first(); await rename('Work 2', 'beta'); log('SERVER ' + J(server())); await second('4', 'refused'); log('SERVER ' + J(server())); await second('4 again', 'refused') },
  async controlDrag() { await setup(OLD); await first(); await drag(); await second('4b drag', 'refused') },
  async windows() {
    await setup(NEW, ['alpha', 'gamma', 'delta']); await move(['alpha'], '6'); const s = await see('6'), win = s.repos.find((x) => x.name === 'delta'); verdict('6: alpha is on the host', movedTo(s, 'alpha'), s.repos.find((x) => x.name === 'alpha')); verdict('6: delta stays on Windows', win?.at === 'local' && /^C:|^D:/i.test(win.path), !!win); grouped('6', s, ['alpha', 'delta'], 'Work'); await folder('6', 'alpha')
  }
}
export async function run(k) { try { await CASES[k]() } catch (e) { log('CASE THREW ' + e.stack); verdict(`${k} ran to its end`, null, e.message); await q.shot('threw').catch(() => '') } finally { try { await q.killApp() } catch {} process.exit(0) } }

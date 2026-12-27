// #86415: files and Explorer of a C:\ worktree whose distro was stopped when Orca started. Run on the PR and on its main base; on main the first and third verdict are expected to fail
import { mkdirSync, writeFileSync } from 'node:fs'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { J, boot, importDistro, inside, known, project, restart, stop, up, verdict, verdicts, watchStopped } from './drive-repair.mjs'
const { log, js, sleep, step } = q, ROOT = 'C:\\qarep', A = 'qamove1a', OUT = 'C:\\qa-outside', INNER = '/home/u/one-in', secs = (t) => Math.round((Date.now() - t) / 100) / 10
const W = `w=(g().worktreesByRepo[A.r]||[]).find(w=>w.path.endsWith('one-wt'))`; let r
const now = () => js(`const vis=e=>e.getClientRects().length,t=[...document.querySelectorAll('*')].filter(e=>vis(e)&&!e.children.length).map(e=>[(e.textContent||'').trim(),e.getBoundingClientRect().x]),L=innerWidth*0.6,on=(re,right)=>t.filter(([s,x])=>re.test(s)&&(x>L)===right).map(([s])=>s.slice(0,300)),bad=/Access denied|is not running|Unable to load|Could not load/;return {file:[...document.querySelectorAll('.monaco-editor .view-lines')].filter(vis).some(e=>/base.one/.test(e.innerText)),fileSays:on(bad,false),explorer:t.some(([s,x])=>s==='a.txt'&&x>L),explorerSays:on(bad,true)}`)
const wording = /WSL distro .qamove1a. is not running\. Open a terminal in it to start it/, names = (l) => l.some((s) => wording.test(s)) && !l.some((s) => /Access denied/.test(s))
const open = () => js(`const ${W};if(!w)return 'worktree not listed';g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(3000);g().setRightSidebarOpen(true);g().setRightSidebarTab('explorer');await g().openFile({filePath:w.path.replace(/\\/$/,'')+'/a.txt',relativePath:'a.txt',worktreeId:w.id,language:'plaintext',mode:'edit'},{preview:false});await zz(4000);return 'opened'`, { r })
/** one real click on the Retry of the file view (left) or the Explorer (right) */
const retry = (right) => q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/^Retry$/.test(b.innerText.trim())&&(b.getBoundingClientRect().x>innerWidth*0.6)===${right})`)).catch(String)
const read = (p, wake) => js(`try{const x=await window.api.fs.readFile({filePath:A.p,...(A.wake?{wakeWslDistro:true}:{})});return 'READ '+JSON.stringify(x).slice(0,120)}catch(e){return String(e.message).slice(0,400)}`, { p, wake })
async function stopped(t) { await stop(A); await restart(`${t}: start with the distro stopped`, []); r = (await known('one')).repo; log(`${t}: ` + await open()); await sleep(3000); const x = await now(); await q.shot(`${t}-stopped`); log(`${t}: ${J(x, 2500)}; distro runs ${up(A)}`); if (x.file || up(A)) throw new Error(`SETUP ${t}: the file is open or the distro runs`); return x }
/** looks until both are back; no clicks */
async function until(t, ms, t0 = Date.now()) { const at = {}; let last = ''; while (Date.now() - t0 < ms) { const x = await now(); if (J(x) !== last) { last = J(x); log(`${t} +${secs(t0)} s: ${last}`) } if (x.file && !x.fileSays.length) at.file ??= secs(t0); if (x.explorer && !x.explorerSays.length) at.explorer ??= secs(t0); if (at.file !== undefined && at.explorer !== undefined) break; await sleep(500) } log(`TIMES ${t}: ${J(at)}`); return at }
const phases = {
  async idle() {
    const x = await stopped('idle'), w = await watchStopped(A, 120000), y = await now(); log(`idle: ${w}; ${J(y, 2500)}`); await q.shot('idle-2min')
    verdict('distro stopped at the start', { 'file view names the stopped distro': names(x.fileSays), 'Explorer names the stopped distro': names(x.explorerSays), 'both still say it after 2 min': names(y.fileSays) && names(y.explorerSays) })
    verdict('distro stays stopped for 2 min', { stays: w === 'stayed stopped' })
    const o = [await read(`${OUT}\\x.txt`, false), await read(`${OUT}\\x.txt`, true)]; log('outside the project: ' + J(o)); verdict('outside path', { 'background read: Access denied': /Access denied/.test(o[0]), 'click: Access denied': /Access denied/.test(o[1]) })
    const i = await read(`\\\\wsl.localhost\\${A}${INNER.replaceAll('/', '\\')}\\a.txt`, false), s = await watchStopped(A, 20000); log(`worktree inside the distro, background read: ${i}; ${s}`); verdict('worktree inside the distro, background read', { 'reads nothing': !/^READ/.test(i), 'does not start the distro': s === 'stayed stopped' })
    const c = [await retry(false), await retry(true)], z = await watchStopped(A, 20000); log(`Retry while it is stopped ${J(c)}: ${z}; ${J(await now(), 2500)}`); verdict('Retry while stopped', { clicked: /clicked/.test(c[0]), 'does not start the distro': z === 'stayed stopped' }) },
  async outside() {
    await stopped('outside'); q.hold(A); for (let i = 0; i < 40 && !up(A); i++) await sleep(500); await sleep(5000); const x = await now(); log(`outside: distro runs ${up(A)}, before Retry ${J(x, 2500)}`); const t0 = Date.now(), c = await retry(false); log('outside: one Retry ' + c); const at = await until('outside, one Retry', 25000, t0); await q.shot('outside-after-retry')
    if (at.file === undefined || at.explorer === undefined) { for (let i = 0; i < 8; i++) { log(`outside: more Retry ${J([await retry(false), await retry(true)])}`); const b = await until(`outside, Retry round ${i + 2} (from the first click)`, secs(t0) * 1000 + 10000, t0); if (b.file !== undefined && b.explorer !== undefined) break } }
    verdict('distro started outside, one Retry', { 'Retry was there': /clicked/.test(c), 'file opens on the first Retry': at.file !== undefined, 'Explorer came back by itself': at.explorer !== undefined }) },
  async terminal() {
    await stopped('terminal'); const c = await js(`const ${W};g().createTab(w.id);await zz(5000);return document.body.innerText.match(/is stopped/)?.[0]??'no card'`, { r }), b = await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/^Start( |$)/.test(b.innerText.trim()))`)).catch(String); for (let i = 0; i < 40 && !up(A); i++) await sleep(1000)
    log(`terminal: card ${c}, Start ${b}, distro runs ${up(A)}`); await js(`const f=g().openFiles.find(f=>/one-wt/.test(f.worktreeId));if(f){g().setActiveFile(f.id);g().setActiveTabType('editor',f.worktreeId)}await zz(2500);return 1`); const t0 = Date.now(), k = await retry(false); log(`terminal: Retry ${k}`); const at = await until('terminal, one Retry', 60000, t0); await q.shot('terminal-after'); verdict('new terminal, then Retry', { 'file is back': at.file !== undefined, 'Explorer is back': at.explorer !== undefined }) }
}
export async function notRunning() {
  app()
  try {
    for (const d of [ROOT, OUT]) mkdirSync(d, { recursive: true }); writeFileSync(`${OUT}\\x.txt`, 'outside\n'); importDistro(A); await stop(A); project(A, 'one', '/mnt'); log(inside(A, `git -C /mnt/c/qarep/one worktree add -b one-inner ${INNER} 2>&1; ls ${INNER}`)); q.hold(A); await boot('start app'); await step('settings', q.basics)
    await js(`await g().updateSettings({experimentalWslHosts:true,editorAutoSave:false,worktreeVisibilityDefaults:{external:'show'}});await zz(2500);const r=await g().addRepoPath(A.p,'git');await zz(1500);const p=(g().projects||[]).find(p=>p.sourceRepoIds?.includes(r.id));await g().updateProject(p.id,{localWindowsRuntimePreference:{kind:'wsl',distro:A.d}});await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await zz(1500);await g().fetchWorktrees(r.id).catch(()=>{});await zz(3000);return 1`, { p: `${ROOT}\\one`, d: A })
    const k = await known('one'); r = k.repo; log('listed ' + J(k.worktrees)); log(await open()); const x = await now(); log('while the distro runs ' + J(x)); if (!x.file || !x.explorer) throw new Error('SETUP: file or Explorer not there while the distro runs')
    for (const [n, f] of Object.entries(phases)) try { log(`##### ${n}`); await f() } catch (e) { log(`${n} THREW ${e.stack}`); await q.shot(`threw-${n}`).catch(() => '') } finally { q.hold(A); await sleep(3000) }
  } catch (e) { log('THREW ' + e.stack); await q.shot('threw').catch(() => '') }
  log('ALL\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); process.exit(0) }

// #84047: many projects added in a row while each is switched to WSL; a list whose scans kept being overtaken must fill in by itself. No agent
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
const { log, js, sleep } = q, N = 12, out = process.env.QA_OUT || process.cwd()
const verdicts = [], verdict = (t, ok, x) => { const v = `VERDICT ${ok === null ? 'NO RESULT' : ok ? 'PASS' : 'FAIL'} ${t} | ${JSON.stringify(x).slice(0, 1500)}`; verdicts.push(v); log(v) }
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', ...a], { cwd, stdio: 'pipe' })
function repos(b) { return Array.from({ length: N }, (_, i) => { const p = `C:\\qa-many\\b${b}\\p${i + 1}`; mkdirSync(p, { recursive: true }); writeFileSync(join(p, 'a.txt'), 'x\n'); git(p, 'init', '-q', '-b', 'main'); git(p, 'add', '-A'); git(p, 'commit', '-qm', 'base'); git(p, 'worktree', 'add', '-q', `${p}-wt`, '-b', 'side'); return p }) }
// how a person or a script does it: with pauses and a listing, without either, and all at once
const WAYS = {
  paused: `const o=[];for(const p of A.ps){const r=await g().addRepoPath(p,'git');await zz(2000);await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'wsl',distro:'qarun'}});await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await zz(500);await g().fetchWorktrees(r.id).catch(()=>{});await zz(1500);o.push([r.id,p])}return o`,
  quick: `const o=[];for(const p of A.ps){const r=await g().addRepoPath(p,'git');await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'wsl',distro:'qarun'}});await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});o.push([r.id,p])}return o`,
  switching: `const o=[];for(const p of A.ps){const r=await g().addRepoPath(p,'git');o.push([r.id,p]);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});for(let i=0;i<9;i++){await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:i%2?{kind:'windows-host'}:{kind:'wsl',distro:'qarun'}});await zz(350)}}return o`
}
const appLog = () => { const f = readdirSync(out).filter((x) => /^app-.*\.log$/.test(x)).sort(); return f.map((x) => readFileSync(join(out, x), 'utf8')).join('\n') }
const overtaken = () => [...appLog().matchAll(/scans of repo ([0-9a-f-]+) in a row were overtaken/g)].map((m) => m[1])
async function batch(b, way) {
  const ps = repos(b), had = overtaken().length, t0 = Date.now(); log(`\n===== batch ${b} ${way}`)
  const made = await js(WAYS[way], { ps }), end = Date.now(); log(`added in ${end - t0} ms`)
  const filled = {}; let first
  for (; Date.now() - end < 210000; await sleep(1000)) { const c = await js(`return Object.fromEntries(A.ids.map(i=>[i,(g().worktreesByRepo[i]||[]).length]))`, { ids: made.map(([i]) => i) }); first ??= made.filter(([i]) => !c[i]).map(([, p]) => p); for (const [i] of made) if (c[i] && filled[i] === undefined) filled[i] = Date.now() - end; if (Object.keys(filled).length === N && Date.now() - end > 40000) break }
  await q.shot(`batch-${b}-${way}`); const lines = overtaken().slice(had), hit = made.filter(([i]) => lines.includes(i)).map(([i, p]) => ({ p, filledAfterMs: filled[i] ?? 'NEVER' })), empty = made.filter(([i]) => filled[i] === undefined).map(([, p]) => p)
  const rows = await js(`return A.ids.map(i=>(g().worktreesByRepo[i]||[]).length)`, { ids: made.map(([i]) => i) })
  verdict(`batch ${b} ${way}: no list stays empty`, empty.length ? false : lines.length ? true : null, { overtaken: lines.length, hit, emptyWhenAdded: first, neverFilled: empty, rows })
}
export async function run(...ways) {
  app(); q.hold('qarun'); q.wsl('-d', 'qarun', '-u', 'u', '--', 'git', 'config', '--global', '--add', 'safe.directory', '*')
  let b = 0; for (const w of ways) try { b++; await q.startApp('mp' + b, { ORCA_WSL_MOVE_AUTO: '0' }); await q.basics(); await batch(b, w); await q.killApp(); await sleep(3000) } catch (e) { log(`BATCH ${b} THREW ${e.stack}`); await q.shot(`threw-${b}`).catch(() => ''); await q.killApp().catch(() => '') }
  log('\n' + verdicts.join('\n')); process.exit(0)
}

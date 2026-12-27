// #87459: a late clean-up of a deleted workspace's fish history must leave the history of a workspace made again at the same path. C: project with fish terminals in the distro
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { use } from './settle.mjs'
import { cases, verdict } from './mv.mjs'
import { newTerminal } from './new-tab.mjs'
import { inside, G, TRACE, screen, enter, notes, sideTerminal, remove } from './background-steps.mjs'
const { log, js, sleep, step } = q, D = 'qarun', HOLD = TRACE + '.hold', J = (x, n = 2500) => (typeof x === 'string' ? x : JSON.stringify(x) ?? 'undefined').slice(0, n), up = () => q.running().split(',').includes(D), iso = (t) => new Date(t).toISOString().slice(11, 23)
const lines = (from) => existsSync(TRACE) ? readFileSync(TRACE, 'utf8').split('\n').filter(Boolean).map((x) => { try { return JSON.parse(x) } catch { return null } }).filter((x) => x && x.t >= from) : []
/** what the clean-up did since `from`: held, released, its fish call in the distro and that call's exit code */
const cleanups = (from) => lines(from).filter((x) => /^(held|released|exit)$/.test(x.k) || (/^child/.test(x.k) && /_history/.test(x.a) && /command rm/.test(x.a)))
const ran = (from) => { const c = cleanups(from), i = c.findIndex((x) => x.k === 'exit' && /^code 0 /.test(x.a)); return i < 0 ? null : c[i].t }
const said = (from) => cleanups(from).map((x) => `${iso(x.t)} ${x.k} ${x.k === 'exit' ? x.a.slice(0, 8) : ''}`).join(', ') || 'none'
async function setup(tag) {
  rmSync(HOLD, { force: true }); await q.killApp().catch(() => ''); use(q.root); q.hold(D); await sleep(3000)
  if (!/fish, version/.test(inside('fish --version'))) log('fish ' + inside('export DEBIAN_FRONTEND=noninteractive; apt-get update -qq >/dev/null 2>&1; apt-get install -y -qq fish >/dev/null 2>&1; fish --version; chsh -s "$(command -v fish)" u; getent passwd u', 'root', 300000)); if (!/fish, version/.test(inside('fish --version'))) throw new Error('SETUP: no fish')
  log('clean-up can be made to fail: ' + inside(`rm -f ~/qa-fail; mkdir -p ~/.config/fish; cat > ~/.config/fish/config.fish <<'QA'\nif test -e ~/qa-fail; and not status is-interactive\n  if string match -q '*command rm*_history*' '*_history*command rm*' -- (tr '\\0\\n' '  ' < /proc/$fish_pid/cmdline)\n    kill -9 $fish_pid\n  end\nend\nQA\nfish --command 'echo config reads well'`))
  const { l, id } = await sideTerminal(tag), all = notes(tag), session = all.map(([, x]) => /"fishSession":\s*"([^"]+)"/.exec(x)?.[1]).find(Boolean), F = `~/.local/share/fish/${session}_history`; const file = () => inside(`test -e ${F} && { stat -c 'written %Y' ${F}; grep -- '- cmd' ${F}; } || echo GONE`); log(`session ${session}, notes ${J(all)}\n  history ${file()}\n  clocks: Windows minus distro ${Date.now() - Number(inside('date +%s%3N'))} ms (call time included)`); if (!session || !/qa two/.test(file())) throw new Error('SETUP: no fish history of this workspace')
  const S = l.wt.find(([x]) => x === id('side'))[1], C = l.wt.find(([x]) => x === id('app'))[1], pending = () => notes(tag).filter(([f, x]) => /pending-delete/.test(f) && x.includes(session))
  const runtime = (p) => js(`await g().updateProject(A.p,{localWindowsRuntimePreference:A.r});await zz(1500);return 1`, { p: l.project, r: p })
  return { tag, l, id, S, C, session, F, file, pending, runtime, sideId: id('side'), appId: id('app') } }
const type = async (list) => { await q.click(q.rect(`[...document.querySelectorAll('.xterm')].find(e=>e.offsetParent)`)); for (const c of list) { await q.type(c); await enter(); await sleep(900) } }
const WSL = { kind: 'wsl', distro: D, git: 'windows-host' }
/** the user deletes the workspace while the distro is stopped */
async function deleteStopped(x) {
  await x.runtime({ kind: 'windows-host' }); await js(`g().setActiveWorktree(A.id);await zz(3000);return 1`, { id: x.appId }); log('stop ' + await q.stopDistro(D)); if (up()) throw new Error('SETUP: the distro does not stay stopped'); const t0 = Date.now(); log('delete ' + J(await remove(x.sideId))); for (let i = 0; i < 40 && !x.pending().length; i++) await sleep(1000); await sleep(5000); log(`deletion said ${J(await js('return window.__del??null'))}; note of the deletion ${J(x.pending().map(([f]) => f))}; distro runs ${up()}; clean-up ${said(t0)}`); if (!x.pending().length || up()) throw new Error('SETUP: no waiting note, or the distro runs'); return t0 }
/** a new workspace at the same path, with a used fish terminal */
async function again(x) {
  log('made again ' + J([G(x.C, 'worktree', 'prune'), G(x.C, 'worktree', 'add', '-B', 'side', x.S)])); await x.runtime(WSL); const id = await js(`const r=A.id.split('::')[0];for(let i=0;i<20;i++){await g().fetchWorktrees(r).catch(()=>{});await zz(1000);const w=(g().worktreesByRepo[r]||[]).find(w=>w.id===A.id);if(w){g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(2000);return w.id}}return null`, { id: x.sideId }); if (id !== x.sideId) throw new Error('SETUP: the new workspace has another id: ' + id)
  const made = await newTerminal(x.tag + '-again'); await type(['echo new one', 'echo new two']); let f = ''; for (let i = 0; i < 20 && !/new two/.test(f); i++) { await sleep(700); f = x.file() } log(`terminal ${made}: ${J(await screen(), 600)}\n  history ${iso(Date.now())} ${f}`); await q.shot(x.tag + '-again'); if (!/new two/.test(f)) throw new Error('SETUP: the new workspace wrote no history: ' + f); return Date.now() }
function judge(t, control, x, from, f) {
  const done = ran(from), left = x.pending().length, info = { cleanupDone: done && iso(done), noteLeft: left, calls: said(from), history: f.slice(0, 300) }; log(`END ${t}: ${J(info)}`)
  if (control) verdict(`${t}, main: the clean-up ran and the new history is gone`, done ? f === 'GONE' : null, info); else verdict(`${t}, fix: the new history stays and the old note is dropped`, left && !done ? null : /new two/.test(f) && !left, info) }
async function late(control) {
  const t = '1 deleted while stopped, made again, late clean-up', x = await setup('fl'); await deleteStopped(x); writeFileSync(HOLD, ''); const s0 = Date.now(); q.hold(D); await sleep(4000); await again(x)
  for (let i = 0; i < 30 && !cleanups(s0).some((y) => y.k === 'held'); i++) await sleep(1000); const c = cleanups(s0); log(`clean-up waits: ${said(s0)}; note ${x.pending().length}`); if (!c.some((y) => y.k === 'held') || c.some((y) => /^child|exit|released/.test(y.k))) { rmSync(HOLD, { force: true }); verdict(t, null, 'the clean-up did not begin, or was not held: ' + said(s0)); return }
  const r = Date.now(); rmSync(HOLD, { force: true }); for (; Date.now() - r < 90000 && x.pending().length; ) await sleep(1000); await sleep(5000); judge(t, control, x, r, x.file()) }
async function retry(control) {
  const t = '2 first clean-up failed, made again, retry', x = await setup('fr'); inside('touch ~/qa-fail'); const t0 = Date.now(); log('delete ' + J(await remove(x.sideId))); let bad = null; for (let i = 0; i < 60 && !bad; i++) { await sleep(500); bad = cleanups(t0).find((y) => y.k === 'exit' && !/^code 0 /.test(y.a)) } log(`deletion said ${J(await js('return window.__del??null'))}; first clean-up ${said(t0)}; note ${x.pending().length}`); if (!bad || !x.pending().length) { inside('rm -f ~/qa-fail'); verdict(t, null, 'the first clean-up did not fail'); return }
  const wrote = await again(x); inside('rm -f ~/qa-fail'); const ok = Date.now(); log(`written ${wrote - bad.t} ms after the failure; from ${iso(ok)} on a clean-up can succeed; so far ${said(t0)}`); for (; Date.now() - bad.t < 200000 && !(ran(ok) && !x.pending().length); ) await sleep(2000); await sleep(4000); judge(t, control, x, ok, x.file()) }
async function gone(x, t, from, ms) { let at = null; for (; Date.now() - from < ms; await sleep(2000)) if (x.file() === 'GONE' && !x.pending().length) { at = Date.now() - from; break } const info = { afterMs: at, noteLeft: x.pending().length, calls: said(from), history: x.file().slice(0, 300) }; verdict(t, at !== null, info); return at }
async function old() {
  const x = await setup('fo'); await deleteStopped(x); const s0 = Date.now(); q.hold(D); await sleep(4000); await x.runtime(WSL); await js(`g().setActiveView('terminal');g().setActiveWorktree(A.id);await zz(3000);return 1`, { id: x.appId }); log('terminal of the other workspace ' + await newTerminal('fo-app')); await type(['echo other workspace']); await gone(x, '3 deleted while stopped, no new workspace: the old history is deleted', s0, 150000)
  const call = cleanups(s0).filter((y) => /^child/.test(y.k)).at(-1), script = call?.a.split('--command ').slice(1).join('--command '); log('the clean-up call: ' + (script ?? 'none')); const at = Number(/-le (\d+)/.exec(script ?? '')?.[1]); if (!at) return log('LOOK no time limit in the call')
  const once = (w) => { inside(`printf -- '- cmd: echo by hand\\n  when: 1\\n' > ${x.F}; touch -d @${w} ${x.F}`); const r = spawnSync('wsl.exe', ['-d', D, '-u', 'u', '--cd', '/', '--exec', 'fish', '--command', script], { encoding: 'utf8', timeout: 30000, windowsHide: true }); const f = x.file() === 'GONE' ? 'deleted' : 'kept'; inside(`rm -f ${x.F}`); return `${f} (exit ${r.status})` }
  const r = { olderBy5s: once(at - 5), sameSecond: once(at), newerBy1s: once(at + 1), newerBy5s: once(at + 5) }; verdict('the same clean-up command by hand: an older file goes, a newer one stays', /^deleted/.test(r.olderBy5s) && /^deleted/.test(r.sameSecond) && /^kept/.test(r.newerBy1s) && /^kept/.test(r.newerBy5s), r) }
async function live() {
  const x = await setup('fv'); await type(['echo last words']); log('history just before ' + x.file()); const t0 = Date.now(); log('delete ' + J(await remove(x.sideId))); await sleep(6000); log(`deletion said ${J(await js('return window.__del??null'))}, ${x.file()}, clean-up ${said(t0)}`); await gone(x, '3b deleted while the distro runs, right after a command: the old history is deleted', t0, 200000) }
export const again2 = async (control) => { app(); await cases(['2 retry', () => retry(control)]) }
export async function run(control) { app(); await cases(['1 late clean-up', () => late(control)], ['2 retry', () => retry(control)], ['3 no new workspace', old], ['3b distro runs', live]) }

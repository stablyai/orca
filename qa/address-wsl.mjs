// #87674: the check of a copied Claude account's address, started from Windows by the app's own runWslGuestNodeHelper, with a login profile that leaves a job behind
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { cases, verdict } from './mv.mjs'
const { log, sleep } = q, D = 'qarun', H = '/home/u', R = `${H}/.local/share/orca/claude-profiles/a1`, J = (x) => JSON.stringify(x) ?? 'undefined'
const inside = (c) => { const r = spawnSync('wsl.exe', ['-d', D, '-u', 'u', '--cd', '/', '--exec', 'bash', '-s'], { input: c + '\n', encoding: 'utf8', timeout: 60000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
/** the profile notes each start of a login shell, in ms */
const profile = (job) => inside(`cat > ${H}/.bash_profile <<'QA'\ndate +%s%3N >> "$HOME/qa-runs"\n${job}\nQA\nbash -n ${H}/.bash_profile && tail -n +2 ${H}/.bash_profile`)
const account = () => inside(`mkdir -p ${R}/home; cd ${R}; rm -f address-checked.json address-pending.json ${H}/wrote ${H}/qa-runs; printf '%s' '{"version":1,"accountId":"a1","runtime":"wsl","distro":"${D}"}' > profile.json; printf '%s' '{"env":{"ANTHROPIC_BASE_URL":"https://proxy.example"}}' > home/settings.json`)
/** the check empties the address, so it is put back too */
const again = () => inside(`rm -f ${R}/address-checked.json ${R}/address-pending.json; printf '%s' '{"env":{"ANTHROPIC_BASE_URL":"https://proxy.example"}}' > ${R}/home/settings.json`)
const look = () => JSON.parse(inside(`j() { pgrep -fc "$1" || true; }; printf '{"now":%s,"jobs":%s,"helpers":%s,"runs":[%s],"wrote":%s}' $(date +%s%3N) $(j '^sleep 3007$') $(j '[n]ew Socket') "$(paste -sd, ${H}/qa-runs 2>/dev/null)" "$([ -e ${H}/wrote ] && stat -c %.3Y ${H}/wrote | tr -d . || echo null)"`))
let send
function driver() {
  const [name, label] = ['claude-profile-wsl.cjs', 'Claude account'], at = join(q.tmp, 'addr'); mkdirSync(at, { recursive: true }); const root = q.root.replaceAll('\\', '/'), ts = join(at, 'driver.ts'), mjs = join(at, 'driver.mjs'); writeFileSync(ts, readFileSync(join(q.here, 'address-driver.ts'), 'utf8').replaceAll('QA_ROOT', root))
  log('bundle ' + q.sh(join(q.root, 'node_modules', 'bun', 'bin', 'bun.exe'), ['build', ts, '--target=node', '--outfile', mjs], 120000).slice(-400)); if (!existsSync(mjs)) throw new Error('SETUP: the driver was not built')
  log(`helper built: ${existsSync(join(q.root, 'out', 'relay', 'wsl', name))}`); const e = {}; for (const k of ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'ProgramFiles', 'ProgramData', 'SystemDrive', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'Path', 'PATH']) if (process.env[k]) e[k] = process.env[k]
  const p = spawn(process.execPath, [mjs, q.root, join(at, 'data'), name, label, D, H], { env: e, cwd: at, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); let o = '', err = ''; p.stdout.on('data', (b) => { o += b }); p.stderr.on('data', (b) => { err += b })
  send = async () => { o = ''; p.stdin.write('go\n'); for (let i = 0; i < 4000 && !/ANSWER .*\n/.test(o) && p.exitCode === null; i++) await sleep(50); const m = o.match(/ANSWER (.*)\n/)?.[1]; if (!m) throw new Error('SETUP: no answer from the driver: ' + err.slice(-600)); return JSON.parse(m) }; return () => p.stdin.end()
}
const good = (r) => r.exit === 0 && !!r.answer && r.answer !== 'retry'
async function all(control) {
  app(); q.hold(D); log('shell of u: ' + inside(`getent passwd u | cut -d: -f7; [ -e ${H}/.bash_profile ] && echo has .bash_profile; true`)); const end = driver(), M = control ? 'main' : 'fix'
  profile('true'); account(); const warm = await send(); log('first run, puts the Node runtime into the distro: ' + J(warm)); if (!good(warm)) throw new Error('SETUP: the check does not work without a job: ' + J(warm))
  const base = []; for (let i = 0; i < 5; i++) { account(); const r = await send(); base.push(r); if (i === 4) log('no job, afterwards ' + J(look())) } log('no job ' + J(base)); const mid = base.map((x) => x.ms).sort((a, b) => a - b)[2]; verdict(`1 no job, ${M}: answered, exit 0`, base.every(good), { ms: base.map((x) => x.ms), answers: base.map((x) => x.answer) })
  for (const [t, away] of [['2 job writes after 3 s, holds both pipes', ''], ['3a the same with >/dev/null', ' >/dev/null'], ['3b the same with 2>/dev/null', ' 2>/dev/null']]) for (let n = 1; n <= 2; n++) {
    account(); if (n === 1) log(`${t}: profile\n` + profile(`(sleep 3; echo x; echo ok > "$HOME/wrote") ${away.trim()} &`)); const r = await send(), first = look(); let l = first; for (let i = 0; i < 16 && l.wrote === null; i++) { await sleep(500); l = look() } const info = { ...r, runs: l.runs.length, fileRightAfter: first.wrote !== null, helpersRightAfter: first.helpers, fileMsAfterProfile: l.wrote === null ? null : Number(l.wrote) - l.runs[0], helpersLater: l.helpers }
    if (!l.runs.length) { verdict(`${t}, run ${n}, ${M}`, null, { ...info, why: 'the login profile did not run' }); continue } if (control) { log(`LOOK ${t}, run ${n}, main: ${J(info)}`); if (n === 1 && !away) verdict(`${t}, main: the file is missing`, l.wrote === null, info) } else verdict(`${t}, run ${n}, fix: exit 0, does not wait for the job, file about 3 s later`, good(r) && r.ms < mid + 1500 && !info.fileRightAfter && info.fileMsAfterProfile !== null && info.fileMsAfterProfile < 4500, { ...info, noJobMs: mid }) }
  account(); log('4 profile\n' + profile('sleep 3007 &')); const three = []; for (let i = 0; i < 3; i++) { if (i) again(); three.push(await send()) } const at = Date.now(), first = look(), over = [first]; while (Date.now() - at < 12000) { await sleep(400); const l = look(); over.push(l); if (!l.jobs && !l.helpers) break } const gone = over.at(-1).jobs || over.at(-1).helpers ? null : Date.now() - at; await sleep(Math.max(0, 6000 - (Date.now() - at))); const last = look(), info = { ms: three.map((x) => x.ms), answers: three.map((x) => x.answer ?? x.error), profileRuns: first.runs.length, rightAfter: [first.jobs, first.helpers], goneAfterMs: gone, after6s: [last.jobs, last.helpers], noJobMs: mid }
  verdict(`4 job never ends, three checks, ${M}: answered as fast as without a job, nothing left 6 s after the last`, first.runs.length < 3 ? null : three.every(good) && three.every((x) => x.ms < mid + 1500) && !last.jobs && !last.helpers, info); if (!control) verdict('4 fix: the jobs were still running right after the last check, so the hand-over was seen', first.runs.length < 3 ? null : first.jobs > 0 && first.helpers > 0, info)
  inside(`pkill -f '^sleep 3007$'; rm -f ${H}/.bash_profile; true`); end()
}
export const run = (control) => cases(['address check with a job from the login profile', () => all(control)])

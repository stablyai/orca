// #83378: choosing an account for a WSL distro must not start a stopped distro. Stand-in claude, made-up accounts, no sign-in. The choice is made with the call the account menu makes
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { hostButton, ready, keys, terminal } from './bridge-drop.mjs'
import { bash, home } from './account-switch.mjs'
const { step, log, js, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, OFF_ = { ...OFF, CLAUDE_CONFIG_DIR: undefined }, tag = 'accst', w = 'accst1', LOG = '/opt/qa-agent/claude-stand-in.jsonl.turns.log'
const ids = { A: 'qa-acct-a', B: 'qa-acct-b' }, cx = { A: 'qa-codex-a', B: 'qa-codex-b' }, cxHome = (id) => `/home/u/.local/share/orca/codex-accounts/${id}/home`, DIR = '/home/u/.local/share/orca/claude-profiles'
const wp = (p) => `/mnt/${p[0].toLowerCase()}${p.slice(2).replaceAll('\\', '/')}`, up = () => q.running().split(',').includes('qarun'), sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex')
const appLog = () => readdirSync(q.out).filter((f) => f.startsWith(`app-${tag}`)).sort().map((f) => readFileSync(join(q.out, f), 'utf8')).join('\n')
const errors = () => appLog().split('\n').filter((l) => /cannot stat|\.tmp\b|Could not update the Claude account|codex-wsl-auth-drain/.test(l)).map((l) => l.slice(0, 300))
const file = () => bash('u', `cd ${DIR} && ls -A | grep selected-wsl; for f in selected-wsl-*; do case $f in *.tmp) ;; *) echo "holds:$(cat $f)";; esac; done`).replaceAll('\n', ' ; ')
const holds = () => { const f = file(); return f.includes(`holds:${home(ids.A)}`) ? 'A' : f.includes(`holds:${home(ids.B)}`) ? 'B' : `? ${f}` }
function plant() {
  const db = new DatabaseSync(q.stateFiles(tag).find((f) => /profile-state\.db$/.test(f))), v = JSON.parse(db.prepare("select payload from profile_state_documents where domain='settings'").get().payload)
  v.claudeManagedAccounts = Object.entries(ids).map(([k, id]) => ({ id, email: `${k.toLowerCase()}@example.invalid`, managedAuthPath: home(id), managedAuthRuntime: 'wsl', wslDistro: 'qarun', wslLinuxAuthPath: home(id), authMethod: 'subscription-oauth', organizationUuid: `qa-org-${k.toLowerCase()}`, createdAt: 1, updatedAt: 1, lastAuthenticatedAt: 1 }))
  v.codexManagedAccounts = Object.entries(cx).map(([k, id]) => ({ id, email: `codex-${k.toLowerCase()}@example.invalid`, managedHomePath: `\\\\wsl.localhost\\qarun${cxHome(id).replaceAll('/', '\\')}`, managedHomeRuntime: 'wsl', wslDistro: 'qarun', wslLinuxHomePath: cxHome(id), createdAt: 1, updatedAt: 1, lastAuthenticatedAt: 1 }))
  const text = JSON.stringify(v), rev = Number(db.prepare("select value from profile_state_meta where key='revision'").get().value) + 1
  db.exec('begin'); db.prepare("update profile_state_meta set value=? where key='revision'").run(String(rev)); db.prepare("update profile_state_documents set payload=?,revision=?,content_hash=?,updated_at=? where domain='settings'").run(text, rev, sha(text), Date.now()); db.exec('commit; pragma wal_checkpoint(truncate)'); db.close()
}
const pick = async (kind, k) => { const t = Date.now(), r = await js(`const r=await window.api[A.kind].select({accountId:A.id,runtime:'wsl',wslDistro:'qarun'}).then(r=>['ok',r?.activeAccountIdsByRuntime],e=>['ERR',e.message]);return r`, { kind, id: (kind === 'claudeAccounts' ? ids : cx)[k] }).catch(String); log(`select ${kind} ${k} ${JSON.stringify(r)?.slice(0, 250)} in ${Date.now() - t} ms`) }
// stopped for 45 s in a row before anything is chosen, so a later start belongs to the choice
const stay = async (ms = 45000) => { for (let i = 0; i < 4; i++) { q.wsl('--terminate', 'qarun'); let since = Date.now(); for (const t = Date.now(); Date.now() - t < 150000; await sleep(500)) { if (up()) since = Date.now(); if (Date.now() - since > ms) return true } log(`the distro came back by itself, try ${i + 1}`) } return false }
const watch = async (ms) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(500)) if (up()) return Date.now() - t; return null }
const lines = () => bash('u', `cat ${LOG} 2>/dev/null`).split('\n').filter(Boolean)
const connect = async () => { if (await ready(3)) return true; log('host button ' + JSON.stringify(await hostButton())?.slice(0, 400)); const ok = await ready(120); await q.leaveSettings(); return ok }
const stoppedCase = async (n, kind, picks) => {
  if (!await stay()) { log(`RESULT case ${n}: SETUP, the distro does not stay stopped`); await q.shot(`case-${n}-setup`); return false }
  const t = Date.now(); let on = null; for (const k of picks) { await pick(kind, k); const s = await watch(3000); if (on === null && s !== null) on = [k, Date.now() - t] }
  const later = await watch(60000); log(`RESULT case ${n}: ${kind} ${picks.join(', ')} chosen while stopped (45 s before it): ${on === null && later === null ? 'the distro is still stopped after 60 s' : `THE DISTRO STARTED, ${on ? `after choice ${on[0]}, ${on[1]} ms after the first one` : `${later} ms after the last choice`}`}`); await q.shot(`case-${n}-stopped`); return true
}
const until = async (k, ms) => { const t = Date.now(); let h; do { h = holds(); if (h === k) return { holds: h, ms: Date.now() - t }; await sleep(1500) } while (Date.now() - t < ms); return { holds: h, ms: `not in ${ms}` } }
/** the account is removed while the distro is stopped: its folder goes, the file stops naming it, and a terminal's claude does not bring the folder back */
async function removal(k, last, connect) {
  const t = `removal of ${k}, ${last ? 'the last WSL account' : 'B still saved'}`, there = () => bash('u', `[ -e ${DIR}/${ids[k]} ] && { echo THERE; find ${DIR}/${ids[k]} | head -20; } || echo gone`).replaceAll('\n', ' '), listing = () => bash('u', `ls -A ${DIR}; for f in ${DIR}/selected-wsl-*; do [ -e "$f" ] && echo "file $(basename $f): $(wc -c < $f) bytes [$(cat $f)]" || echo "no selected file"; done`).replaceAll('\n', ' ; ')
  if (!await connect()) throw new Error('SETUP: host not connected'); await pick('claudeAccounts', k); const f = await until(k, 60000); log(`${t}: before, file ${JSON.stringify(f)}, folder ${there()}`); if (f.holds !== k) { log(`RESULT ${t}: SETUP, the file does not hold ${k}`); return }
  if (!await stay()) { log(`RESULT ${t}: SETUP, the distro does not stay stopped`); return } const t0 = Date.now(), r = await js(`return await window.api.claudeAccounts.remove({accountId:A.id}).then(r=>['ok',r?.accounts?.map(a=>a.id)],e=>['ERR',e.message])`, { id: ids[k] }).catch(String), ms = Date.now() - t0, ran = up(), now = [there(), listing()]; await sleep(10000); q.hold('qarun')
  log(`RESULT ${t}: remove ${JSON.stringify(r)} in ${ms} ms, distro running then ${ran}; right after it: folder ${now[0]}, ${now[1]}; 10 s later: folder ${there()}, ${listing()}`); await q.shot(`removed-${k}`)
  const ok = await connect(); await openIt(`/home/u/${w}/cw`); const n = lines().length; log('terminal ' + JSON.stringify(await terminal())); await keys('claude'); const W = await q.win(); await W.press('Enter', 13); await sleep(400); await W.send('Input.dispatchKeyEvent', { type: 'char', text: '\r' }); W.close(); await sleep(12000); await q.shot(`removed-${k}-claude`)
  log(`RESULT ${t}, claude run in a terminal (host ready ${ok}): stand-in lines ${JSON.stringify(lines().slice(n).map((x) => x.slice(0, 300)))}, running ${bash('u', 'pgrep -xa claude | head -3').replaceAll('\n', ' ; ') || 'none'}; folder ${there()}, ${listing()}`); const X = await q.win(); await X.press('c', 67, 2); await sleep(500); await X.press('c', 67, 2); X.close(); bash('u', 'pkill -x claude'); await sleep(3000)
}
/** after a choice made while stopped: which account a claude typed into a new Orca terminal gets, and when */
const typed = async (t, t0) => {
  await openIt(`/home/u/${w}/cw`); const n = lines().length; await js(`const id=g().activeWorktreeId,t=g().createTab(id);await zz(1500);if(t?.id)g().setActiveTab?.(t.id);return t?.id`).catch(String); for (let i = 0; i < 3 && /clicked/.test(await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.offsetParent&&/^Got it$/.test(b.innerText.trim()))`))); i++) await sleep(700); const at = Date.now() - t0; let got = [], tries = 0
  for (; !got.length && Date.now() - t0 < 180000; tries++) { await terminal(); await keys('claude'); const W = await q.win(); await W.press('Enter', 13); await sleep(400); await W.send('Input.dispatchKeyEvent', { type: 'char', text: '\r' }); W.close(); for (const s = Date.now(); Date.now() - s < 12000 && !got.length; await sleep(500)) got = lines().slice(n) }
  const who = Object.keys(ids).filter((k) => got.some((x) => x.includes(home(ids[k])))).join('+'); log(`RESULT ${t}: new terminal asked for ${at} ms after the start, claude ran ${got.length ? `${Date.now() - t0} ms after it` : 'NOT in 180 s'}, typed ${tries} times, on account ${who || 'none named'} (A expected), file then ${holds()}, ${JSON.stringify(got.map((x) => x.slice(0, 260)))}`); await q.shot(t.replace(/\W+/g, '-')); const X = await q.win(); await X.press('c', 67, 2); await sleep(500); await X.press('c', 67, 2); X.close(); bash('u', 'pkill -x claude'); await sleep(3000)
}
/** outside: distro started by another program, Orca open. restart: Orca restarted while the distro is stopped */
async function later(connect) {
  for (const how of ['outside', 'restart']) {
    if (!await connect()) throw new Error('SETUP: host not connected'); await pick('claudeAccounts', 'B'); if ((await until('B', 60000)).holds !== 'B') { log(`RESULT ${how}: SETUP, the file does not hold B`); continue }
    if (!await stoppedCase(how, 'claudeAccounts', ['A'])) continue; if (how === 'restart') { await q.quitApp(); await q.killApp().catch(() => ''); await step('start with the distro stopped', () => q.startApp(tag, OFF)); await sleep(15000); log(`after the restart: distro running ${up()}`) }
    const t0 = Date.now(); if (how === 'outside') q.hold('qarun'); await typed(how, t0); log(`RESULT ${how}, file 60 s later: ${JSON.stringify(await until('A', 60000))}`)
  }
}
/** a terminal of the old bridge (the project is a \\wsl.localhost folder, no WSL host): when the choice reaches the file, when the prompt is there, and which account a claude gets that is typed at once and one typed after the file changed */
async function oldBridge() {
  // the shell's `claude` keeps a CLAUDE_CONFIG_DIR that is set already, so the test folder must not be set here
  const U = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw`, LOCAL = 'C:\\qa-local', SEL = `${DIR}/selected-wsl-*`; bash('u', `mkdir -p /mnt/c/qa-local`); const add = (p, k) => js(`const r=await g().addRepoPath(A.p,A.k);await zz(4000);return r&&[r.path,r.executionHostId??'local']`, { p, k })
  log('projects ' + JSON.stringify([await step('add the bridge project', () => add(U, 'git')), await step('add a Windows folder', () => add(LOCAL, 'folder'))])); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); plant(); q.hold('qarun'); await step('start with the accounts', () => q.startApp(tag, OFF_)); await sleep(12000); log('hosts ' + JSON.stringify(await js(`return await window.api.runtimeEnvironments.wslHosts.getStatuses()`)))
  const away = async () => { log('tabs closed ' + JSON.stringify(await js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>/wsl/.test(w.path));for(const t of [...(g().tabsByWorktree[w.id]||[])])g().closeTab(t.id);await zz(1500);const l=Object.values(g().worktreesByRepo).flat().find(w=>/qa-local/.test(w.path));if(l)g().setActiveWorktree(l.id);await zz(5000);return [(g().tabsByWorktree[w.id]||[]).length,l?.path,g().activeWorktreeId===l?.id]`))) }
  const got = async (n, ms) => { let l = []; for (const t = Date.now(); Date.now() - t < ms && !l.length; await sleep(400)) l = lines().slice(n); return l }, who = (l) => Object.keys(ids).filter((k) => l.some((x) => x.includes(home(ids[k])))).join('+') || (l.length ? 'none named' : 'NOT RUN'), stopIt = async () => { const X = await q.win(); await X.press('c', 67, 2); await sleep(500); await X.press('c', 67, 2); X.close(); bash('u', 'pkill -x claude'); await sleep(2500) }
  const type = async () => { await terminal(); await keys('claude'); const at = Date.now(), W = await q.win(); await W.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', unmodifiedText: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await W.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); W.close(); return at }
  for (const how of ['outside', 'restart']) try {
    q.hold('qarun'); await sleep(3000); await pick('claudeAccounts', 'B'); if ((await until('B', 60000)).holds !== 'B') { log(`RESULT old bridge, ${how}: SETUP, the file does not hold B, ${file()}`); continue } kept = lines().length; await away(); await sleep(5000)
    if (!await stoppedCase(`old-${how}`, 'claudeAccounts', ['A']) || up()) { log(`RESULT old bridge, ${how}: SETUP, stopped state not reached`); continue }
    if (how === 'outside') { q.hold('qarun'); await sleep(8000); log(`RESULT old bridge, outside: distro started outside Orca, 8 s later the file holds ${holds()}`) }
    else { await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); log(`distro running after quit ${up()}`); await step('start with the distro stopped', () => q.startApp(tag, OFF_)); const on = await watch(60000); log(`RESULT old bridge, restart: ${on === null ? 'distro still stopped 60 s after the restart' : `THE DISTRO STARTED ${on} ms after the restart`}, choice in Orca ${JSON.stringify(await js(`return g().settings.activeClaudeManagedAccountIdsByRuntime`))}`); await q.shot('old-restart-stopped') }
    const n = lines0(), t0 = Date.now(); void openIt(U).catch(() => ''); let prompt = null; while (Date.now() - t0 < 120000) { if (await js(`return [...document.querySelectorAll('.xterm')].some(e=>e.offsetParent&&/u@[^\\n]*\\$/.test(e.innerText.replace(/\\u00a0/g,' ')))`).catch(() => false)) { prompt = Date.now() - t0; break } if (Date.now() - t0 > 9000 && !(await js(`return (g().tabsByWorktree[g().activeWorktreeId]||[]).length`))) await js(`g().createTab(g().activeWorktreeId);return 1`); await sleep(100) }
    if (prompt === null) { log(`RESULT old bridge, ${how}: SETUP, no prompt in 120 s`); await q.shot(`old-${how}-no-prompt`); continue }
    const skip = n ?? 0, at = await type(), one = await got(skip, 20000); await q.shot(`old-${how}-claude-at-once`); await stopIt(); const f = await until('A', 90000), stamp = bash('u', `date +%s%3N; stat -c %.3Y ${SEL}`).split('\n'), changed = Math.round(Number(stamp[1]) * 1000) - Number(stamp[0]) + Date.now() - t0
    const m = lines().length, at2 = await type(), two = await got(m, 20000); await q.shot(`old-${how}-claude-later`); await stopIt()
    log(`RESULT old bridge, ${how}: ms after the terminal was opened: prompt ${prompt}, file changed ${changed} (${JSON.stringify(f)}; ${changed < -2000 ? 'BEFORE the terminal was opened' : ''}); claude entered at ${at - t0} used account ${who(one)}; claude entered at ${at2 - t0}, after the file changed, used account ${who(two)} (A expected); ${file()}; ${JSON.stringify([one, two].map((l) => l.map((x) => x.slice(0, 220))))}`)
  } catch (e) { log(`CASE ${how} THREW ` + e.stack); await q.shot(`old-${how}-threw`).catch(() => '') }
}
const NAMES = ['api.anthropic.com', 'console.anthropic.com', 'platform.claude.com', 'claude.ai'], UD = '/opt/qa-usage', HOSTS = 'C:\\Windows\\System32\\drivers\\etc\\hosts'
/** #83197: the usage names go to a stand-in inside the distro, on Windows to nothing. Orca is only started after this is proved, on both sides */
async function redirect(first) {
  if (!process.env.GITHUB_ACTIONS) throw new Error('only on a runner')
  if (first) {
    log('real addresses blocked on Windows: ' + q.ps(`$a=@(); foreach($n in '${NAMES.join("','")}'){ $a+=(Resolve-DnsName $n -ErrorAction SilentlyContinue | ? IPAddress | % IPAddress) }; $a=@($a|sort -Unique); if($a.Count){ New-NetFirewallRule -DisplayName qa-usage-block -Direction Outbound -Action Block -RemoteAddress $a | Out-Null }; "$($a.Count) addresses"`))
    q.ps(`Add-Content -Path '${HOSTS}' -Value "\`r\`n127.0.0.2 ${NAMES.join(' ')}\`r\`n100::1 ${NAMES.join(' ')}"; ipconfig /flushdns | Out-Null`); log('stop, so that the distro takes the names over ' + await q.stopDistro('qarun')); q.hold('qarun')
    log('certificate ' + q.wsl('-d', 'qarun', '-u', 'root', '--', 'bash', wp(join(import.meta.dirname, 'usage', 'setup.sh')), wp(join(import.meta.dirname, 'usage', 'server.cjs')))); weekly(100, 15)
  }
  bash('root', `grep -q '127.0.0.2 *${NAMES[0]}\\|127.0.0.2.*${NAMES[0]}' /etc/hosts || printf '127.0.0.2 ${NAMES.join(' ')}\\n100::1 ${NAMES.join(' ')}\\n' >> /etc/hosts; rm -f ${UD}/up; setsid node ${UD}/server.cjs > ${UD}/server.log 2>&1 < /dev/null & sleep 3; ls ${UD}`)
  const at = bash('u', `for n in ${NAMES.join(' ')}; do getent ahosts $n | awk '{print $1}'; done | sort -u`).split('\n').filter(Boolean), c = bash('u', `curl -sS -m 10 -D - https://${NAMES[0]}/qa-proof`), n = bash('u', `node --use-system-ca -e "fetch('https://${NAMES[0]}/qa-proof').then(r=>console.log(r.headers.get('x-qa-stand-in')),e=>console.log('ERR',e.cause?.code))"`)
  const w = q.ps(`foreach($n in '${NAMES.join("','")}'){ [Net.Dns]::GetHostAddresses($n) | % IPAddressToString } `).split(/\r?\n/).filter(Boolean), wc = q.sh('curl.exe', ['-sS', '-m', '10', '-D', '-', `https://${NAMES[0]}/qa-proof`]), ok = (l) => l.length > 0 && l.every((x) => ['127.0.0.2', '100::1'].includes(x.trim()))
  log(`PROOF distro: names go to ${JSON.stringify([...new Set(at)])}, curl ${JSON.stringify(c.slice(0, 200))}, node ${n}; Windows: names go to ${JSON.stringify([...new Set(w)])}, curl ${JSON.stringify(wc.slice(0, 200))}`)
  if (!ok(at) || !/x-qa-stand-in: yes/i.test(c) || !ok(w) || (/HTTP\//.test(wc) && !/x-qa-stand-in: yes/i.test(wc))) throw new Error('SETUP: the usage name is not safely redirected; Orca not started')
}
const iso = (min) => new Date(Date.now() + min * 60000).toISOString(), weekly = (used, min) => log(`stand-in answers weekly ${used}, reset in ${min} min ${bash('root', `cat > ${UD}/answer.json <<'J'\n${JSON.stringify({ five_hour: { utilization: 0, resets_at: iso(300) }, seven_day: { utilization: used, resets_at: iso(min) } })}\nJ`)}`)
const requests = () => bash('u', `cat ${UD}/requests.log 2>/dev/null`).split('\n').filter(Boolean).map((l) => JSON.parse(l))
/** a chat that ends on a limit resetting in 180 s; what happens until `ms` after `from` */
async function limited(name) {
  const r0 = requests().length, n = lines().length; await openIt(`/home/u/${w}/cw`); for (let i = 0; i < 4; i++) { const r = await step(`chat ${name}`, () => q.newChat(`limit-180 ${name}`), 400); if (!/NOCARD|NOCHAT/.test(JSON.stringify(r))) break; await q.esc(); await sleep(4000) }
  let reset = null; for (const t = Date.now(); Date.now() - t < 60000 && !reset; await sleep(1000)) reset = Number(lines().slice(n).map((l) => /LIMIT resets (\d+)/.exec(l)?.[1]).find(Boolean)) || null; if (!reset) { await q.shot(`limit-${name}-setup`); throw new Error('SETUP: the chat did not end on the limit ' + JSON.stringify(lines().slice(n)).slice(0, 600)) }
  await sleep(3000); await q.shot(`limit-${name}`); log(`${name}: limit resets at ${new Date(reset).toISOString()}, window says ${JSON.stringify(await js(`return (document.body.innerText.match(/[^\\n]*(limit|continue|resets?)[^\\n]*/gi)||[]).slice(0,8)`))}`); return { name, reset, r0, n }
}
const seen = (c) => ({ requests: requests().slice(c.r0).map((r) => [Math.round((r.at - c.reset) / 1000), r.url, r.agent, r.weekly, r.madeUpToken]), continues: lines().slice(c.n).filter((l) => / PROMPT /.test(l) && !/PROMPT limit-/.test(l)).map((l) => [Math.round((Date.parse(l.slice(0, 24)) - c.reset) / 1000), l.split(' PROMPT ')[1].slice(0, 90)]) })
const waitTo = async (t) => { while (Date.now() < t) await sleep(Math.min(5000, Math.max(200, t - Date.now()))) }
const usage = {
  async weekly() {
    log('switch on ' + JSON.stringify(await js(`await g().updateSettings({claudeOAuthUsageEnabled:true,nativeChatAutoContinueAfterUsageLimit:true,automaticAccountSwitching:false});await zz(6000);return [g().settings.claudeOAuthUsageEnabled,g().settings.nativeChatAutoContinueAfterUsageLimit,g().settings.automaticAccountSwitching]`)))
    const W = Date.now() + 15 * 60000; weekly(100, 15); const c = await limited('weekly'); await waitTo(c.reset + 6 * 60000); const a = seen(c); log(`RESULT case 1, weekly still full, 6 min after the reset [seconds after the 3-minute reset, ...]: ${JSON.stringify(a)}`); await q.shot('case1-held')
    await waitTo(W + 2000); weekly(0, 7 * 24 * 60); await waitTo(W + 6 * 60000); log(`RESULT case 1, weekly reset came ${Math.round((W - c.reset) / 1000)} s after the first one, 6 min later: ${JSON.stringify(seen(c))}`); await q.shot('case1-after-weekly')
  },
  async off() {
    weekly(100, 60); log('switch off, host connected ' + JSON.stringify(await js(`await g().updateSettings({claudeOAuthUsageEnabled:false,nativeChatAutoContinueAfterUsageLimit:true,automaticAccountSwitching:false});await zz(8000);return g().settings.claudeOAuthUsageEnabled`)))
    const c = await limited('off'); await waitTo(c.reset + 5 * 60000); log(`RESULT case 2, switch off, 5 min after the reset: ${JSON.stringify(seen(c))}`); await q.shot('case2')
  },
  async late(connect) {
    weekly(100, 40); log('switch on ' + JSON.stringify(await js(`await g().updateSettings({claudeOAuthUsageEnabled:true});await zz(8000);return g().settings.claudeOAuthUsageEnabled`))); const c = await limited('late'); await sleep(8000); await step('quit before the reset', () => q.quitApp()); await q.killApp().catch(() => ''); await step('stop the distro', () => q.stopDistro('qarun')); log(`stopped ${Math.round((c.reset - Date.now()) / 1000)} s before the reset, running ${up()}`)
    await waitTo(c.reset + 200000); if (up()) log('SETUP: the distro was running at the reset'); q.hold('qarun'); await redirect(false); const at = Math.round((Date.now() - c.reset) / 1000); await step('start both again', () => q.startApp(tag, OFF)); await sleep(8000); const ok = await connect(); await openIt(`/home/u/${w}/cw`); await sleep(6 * 60000); log(`RESULT case 3, first look late (Orca started ${at} s after the reset, host ready ${ok}): ${JSON.stringify(seen(c))}`); await q.shot('case3')
  }
}
let kept = 0
/** the stand-in's lines so far; the distro is only asked while it runs */
const lines0 = () => { if (up()) kept = lines().length; return kept }
export async function run(only, ...cases) {
  try {
    app(); q.hold('qarun'); q.buildAgent(); const out = join(q.bin, 'claude-linux')
    log('build ' + q.sh(join(q.root, 'node_modules', 'bun', 'bin', 'bun.exe'), ['build', '--compile', '--target=bun-linux-x64', join(import.meta.dirname, 'stand-in-claude.cjs'), '--outfile', out], 240000).slice(-200))
    log('install ' + bash('root', `mkdir -p /opt/qa-agent && cp '${wp(out)}' /opt/qa-agent/claude && chmod 755 /opt/qa-agent/claude && chown -R u /opt/qa-agent && ln -sf /opt/qa-agent/claude /usr/local/bin/claude; ls -l /usr/local/bin`)); log(q.guest('qarun', 'guest-811.sh', w, 'unusedst', '', ''))
    for (const [k, id] of Object.entries(ids)) { const l = k.toLowerCase(); log(`account ${k} ` + bash('u', `mkdir -p ${home(id)} ${cxHome(cx[k])} && printf '%s' '{"oauthAccount":{"emailAddress":"${l}@example.invalid","accountUuid":"qa-${l}","organizationUuid":"qa-org-${l}"}}' > ${home(id)}/.claude.json; echo ${cx[k]} > ${cxHome(cx[k])}/.orca-managed-home; ls -A ${home(id)} ${cxHome(cx[k])}`)) }
    if (cases.length) { await redirect(true); log('made-up login ' + bash('u', `printf '%s' '{"claudeAiOauth":{"accessToken":"qa-made-up-token","refreshToken":"qa-made-up-refresh","expiresAt":4102444800000,"scopes":["user:inference","user:profile"],"subscriptionType":"max"}}' > ${home(ids.A)}/.credentials.json; chmod 600 ${home(ids.A)}/.credentials.json; ls -A ${home(ids.A)}`)) }
    await step('start app', () => q.startApp(tag, only === 'oldbridge' ? OFF_ : OFF)); await step('settings', q.basics); if (only === 'oldbridge') return await oldBridge(); await step('add host', () => q.addHost('qarun'), 300)
    await step('add project on the host', () => js(`const r=await g().addRepoPath(A.p,'git',{runtimeEnvironmentId:'wsl:qarun'});await zz(4000);return r&&[r.path,r.executionHostId]`, { p: `/home/u/${w}/cw` })); await sleep(3000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); plant(); q.hold('qarun')
    await step('start with the accounts', () => q.startApp(tag, OFF)); await sleep(12000); log('accounts known to the app ' + JSON.stringify(await js(`return [g().settings.claudeManagedAccounts?.map(a=>[a.id,a.wslDistro]),g().settings.codexManagedAccounts?.map(a=>[a.id,a.wslDistro])]`)))
    if (!await connect()) throw new Error('SETUP: host not connected'); const made = await step('open it', () => openIt(`/home/u/${w}/cw`)); if (!made?.id) throw new Error('SETUP: the project is not listed')
    let at = 0; const chat = async (t) => { at = lines().length; for (let i = 0; i < 4; i++) { const r = await step('new chat', () => q.newChat(t), 500); if (!/NOCARD|NOCHAT/.test(JSON.stringify(r))) break; await q.shot(`no-card-${i}`); await q.esc(); await sleep(4000) } await sleep(8000); const l = lines().slice(at); return Object.keys(ids).filter((k) => l.some((x) => x.includes(home(ids[k])))).join('+') || `none ${l.join(' / ').slice(0, 300)}` }
    await pick('claudeAccounts', 'A'); log('file after choosing A ' + JSON.stringify(await until('A', 60000)) + ' ' + file()); const c0 = await chat('turn-1 first'); log(`RESULT setup: the chat runs on account ${c0}`); await q.shot('setup'); if (c0 !== 'A') throw new Error('SETUP: the chat does not run on account A')
    if (only === 'later') return await later(connect)
    if (only === 'usage') { for (const x of cases) try { await usage[x](connect) } catch (e) { log(`CASE ${x} THREW ` + e.stack); await q.shot(`usage-${x}-threw`).catch(() => '') } log('all requests ' + JSON.stringify(requests().map((r) => [new Date(r.at).toISOString(), r.method, r.url, r.agent, r.weekly])).slice(0, 3000) + ' TLS errors ' + bash('u', `cat ${UD}/tls-errors.log 2>/dev/null | head -5`)); return }
    if (only === 'removal') { for (const k of ['A', 'B']) await removal(k, k === 'B', connect); return }
    if (await stoppedCase(1, 'claudeAccounts', ['B', 'A', 'B'])) { const ok = await connect(); const f = await until('B', 90000); log(`RESULT case 1, after Start: host ready ${ok}, file ${JSON.stringify(f)} ${file()}`); await openIt(`/home/u/${w}/cw`); log(`RESULT case 1, a new chat runs on account ${await chat('turn-1 second')} (B expected)`); await q.shot('case-1-chat') }
    if (await stoppedCase(2, 'claudeAccounts', ['A'])) { q.hold('qarun'); const t = Date.now(), seen = []; let last = null; while (Date.now() - t < 240000) { const h = holds(); if (h !== last) { seen.push([h, Date.now() - t]); last = h } if (h === 'A' && Date.now() - t > 62000) break; await sleep(1500) } log(`RESULT case 2, distro started outside Orca: file over time ${JSON.stringify(seen)} (A expected), ${file()}`) }
    { const ok = await connect(); q.hold('qarun'); await sleep(8000); const n0 = errors().length; for (let i = 0; i < 10; i++) { await pick('claudeAccounts', i % 2 ? 'A' : 'B'); await sleep(3000) } await sleep(10000); log(`RESULT case 3, ten choices 3 s apart, host ready ${ok}: file ${file()} (A expected), new error lines ${JSON.stringify(errors().slice(n0))}`)
      const n1 = errors().length; await js(`await Promise.all([A.b,A.a,A.b,A.a,A.b].map((id,i)=>zz(i*150).then(()=>window.api.claudeAccounts.select({accountId:id,runtime:'wsl',wslDistro:'qarun'}))));return 1`, { a: ids.A, b: ids.B }).catch((e) => log(String(e))); await sleep(15000); log(`RESULT case 3 extra, five choices 150 ms apart: file ${file()} (B expected), new error lines ${JSON.stringify(errors().slice(n1))}`) }
    await pick('codexAccounts', 'A'); await sleep(5000); await stoppedCase(4, 'codexAccounts', ['B', 'A', 'B'])
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } finally { log('RESULT all error lines ' + JSON.stringify(errors()).slice(0, 3000)); try { await q.killApp() } catch {} process.exit(0) }
}

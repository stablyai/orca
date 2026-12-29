// #90551: checkpoint clean-up and a stopped distro, with the real service, cleaner and row storage of one build, from Node on Windows.
// node run.mjs <main|pr> <lib.cjs> <distro B>. A = qarun, kept running. The only state probe is `wsl -l --running -q`, which starts nothing (shown by the control).
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
const [, , BUILD, LIB, B] = process.argv, out = process.env.QA_OUT, A = 'qarun', T0 = performance.now()
mkdirSync(out, { recursive: true }); mkdirSync('C:\\qarw', { recursive: true })
const log = (s) => { const l = `${new Date().toISOString().slice(11, 23)} [${BUILD}] ${s}`; console.log(l); appendFileSync(join(out, 'log.txt'), l + '\n') }
const verdict = (what, ok, more) => log(`VERDICT ${ok === null ? 'NO RESULT' : ok === 'info' ? 'INFO' : ok ? 'PASS' : 'FAIL'} ${BUILD} ${what} | ${JSON.stringify(more)}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), q = (s) => `'${s.replaceAll("'", `'\\''`)}'`
const env = Object.fromEntries(['SystemRoot', 'PATH', 'Path', 'SystemDrive', 'USERPROFILE'].filter((n) => process.env[n]).map((n) => [n, process.env[n]])); env.WSL_UTF8 = '1'
function sh(d, script, { ok = true, user = 'u' } = {}) { const r = spawnSync('wsl.exe', ['-d', d, '-u', user, '--exec', 'bash', '-s'], { input: 'set -e\n' + script, encoding: 'utf8', timeout: 120000, env, windowsHide: true }); if (ok && r.status !== 0) throw new Error(`SETUP ${d} exit ${r.status}: ${r.stderr.slice(-400)}`); return r.stdout }
const unc = (d, p) => `\\\\wsl.localhost\\${d}${p.replaceAll('/', '\\')}`
/** Async, so the clean-up under test keeps running meanwhile. */
const wsl = (...a) => new Promise((r) => { const p = spawn('wsl.exe', a, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; p.stdout.on('data', (x) => (o += x)); p.on('close', (code) => r({ code, lines: o.replaceAll('\0', '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean) })) })
const isUp = async (d) => (await wsl('-l', '--running', '-q')).lines.includes(d)
/** Looks every 0.4 s for `ms`; says when B was seen running first. */
async function watch(ms = 15000) { const t = performance.now(); let looks = 0, up = 0, first = null; while (performance.now() - t < ms) { const at = Math.round(performance.now() - t); looks++; if (await isUp(B)) { up++; first ??= at } await sleep(400) } return { startedB: up > 0, firstSeenMs: first, looks, up } }
/** Stops B and waits until Orca's remembered answers (15 s) are too old to be used. */
async function stopB(wait = 25000) { await wsl('--terminate', B); await sleep(wait); if (await isUp(B)) throw new Error('SETUP: B does not stay stopped') }
const hold = (d) => spawn('wsl.exe', ['-d', d, '-u', 'u', '--exec', 'sleep', '7000'], { stdio: 'ignore', env, windowsHide: true })
const { RewindCheckpointService, sqliteCheckpointStorage, classifyProjectDriveLetters, blockedWslDistroForPath } = createRequire(import.meta.url)(LIB)
const { storage } = sqliteCheckpointStorage(); let warnings = []
const w = (m, x) => warnings.push(`${m}: ${((t) => (t.length > 6000 ? t.slice(0, 200) + ' [...] ' + t.slice(-600) : t))(`${x?.error?.message ?? ''} ${x?.error?.stderr ?? ''}`)}`), service = new RewindCheckpointService(storage, { warn: w, error: w }), cleaner = service['cleaner']
const rows = async (sessionId) => (await storage.read({ kind: 'list-session', sessionId })).map((r) => r.status)
const make = (d, p) => sh(d, `rm -rf ${q(p)}; mkdir -p ${q(p)}; cd ${q(p)}; git init -q -b main; git config user.name qa; git config user.email qa@example.invalid; echo one > a.txt; git add .; git commit -qm one; echo edited > a.txt`)
const capture = async (sessionId, itemId, cwd, wslDistro) => { await service.captureTurnBaseline({ sessionId, itemId, cwd, wslDistro }); const s = await rows(sessionId); if (!s.includes('ready')) throw new Error(`SETUP: capture of ${sessionId} is ${s} ${warnings}`) }
/** Constructed: no build makes a checkpoint through a mapped letter on this runner, so a real one made through the share gets the letter's spelling. */
const captureOnLetter = async (sessionId, itemId, p, z) => { await capture(sessionId, itemId, unc(B, p), null); const row = (await storage.read({ kind: 'list-session', sessionId })).find((x) => x.itemId === itemId); await storage.write({ kind: 'upsert', row: { ...row, cwd: z, wslDistro: null, gitCommonDir: z + '\\.git' } }); const now = (await storage.read({ kind: 'list-session', sessionId })).find((x) => x.itemId === itemId); if (now.cwd !== z) throw new Error('SETUP: the row did not take the letter'); log(`constructed row: ${JSON.stringify(now)}`) }
const refsInB = (p) => sh(B, `git -C ${q(p)} for-each-ref --format='%(refname)' refs/orca/checkpoints/`).trim().split('\n').filter(Boolean).length
/** What the app does at its start: asks Windows where the letter leads. Here while B still runs. */
const lookUp = async (z) => { await classifyProjectDriveLetters([z]); log(`Orca looked up ${z.slice(0, 2)} while B runs; it now says ${JSON.stringify(await blockedWslDistroForPath(z))} (null: may be opened)`) }
const TRACE = process.env.QA_TRACE, touched = (t0) => { if (!TRACE || !existsSync(TRACE)) return log('no trace'); const c = readFileSync(TRACE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.t >= t0 && x.k !== 'loaded' && !x.a.includes(`-d ${A}`) && !x.a.toLowerCase().includes('\\' + A)); log(`calls that can reach B: ${c.length}`); for (const x of c.slice(0, 5)) log(`  +${x.t - t0} ms ${x.k} ${x.a.slice(0, 300)}\n${x.s.split('\n').slice(0, 16).join('\n')}`) }
let n = 0; const turnInA = async () => { warnings = []; await capture('chat-a', `turn-${++n}`, unc(A, '/home/u/qarw/a'), A) }
const debt = (sessionId) => storage.write({ kind: 'mark-deleting', sessionId })
const ONLY = existsSync('qa/cleanup/only') && new RegExp(readFileSync('qa/cleanup/only', 'utf8').trim())
const guarded = async (name, f) => { if (ONLY && !ONLY.test(name)) return; try { await f() } catch (e) { verdict(name, null, String(e?.stack ?? e).slice(0, 600)) } }
const CALLS = 'C:\\qarw\\calls.txt', calls = () => (existsSync(CALLS) ? readFileSync(CALLS, 'utf8').split('\n').filter(Boolean) : [])

const holdA = hold(A); await sleep(3000); make(A, '/home/u/qarw/a')
// Warm-up: the first commands into a distro are slow.
await turnInA(); log(`node ${process.version}, A=${A} B=${B}, ${sh(A, 'git --version').trim()}`)
await guarded('control', async () => { sh(B, 'true'); await stopB(); const c = await watch(); verdict('control: B stopped, nothing done', !c.startedB, c) })

for (const given of [B, null]) await guarded(`cases 1 to 3, distro ${given}`, async () => {
  const kind = given ? 'chat names the distro' : 'moved project, wslDistro null', k = given ? 'named' : 'null', [one, two] = ['one', 'two'].map((x) => `/home/u/qarw/${x}-${k}`), [c1, c2] = [`chat-one-${k}`, `chat-two-${k}`]
  const up = hold(B); await sleep(2000); make(B, one); make(B, two); await sleep(1000); await capture(c1, 'i', unc(B, one), given); await capture(c2, 'i', unc(B, two), given); await debt(c2); const had = [refsInB(one), refsInB(two)]; up.kill(); await stopB()
  if (had.join() !== '1,1') throw new Error('SETUP: refs ' + had)
  warnings = []; const t = performance.now(), del = cleaner.deleteSessionCheckpoints(c1).then(() => Math.round(performance.now() - t)), s1 = await watch()
  verdict(`case 1 (${kind}): delete a chat of B while B is stopped`, !s1.startedB, { ...s1, deleteMs: await del, rowsLeft: await rows(c1), warnings })
  await stopB(); await turnInA(); const s2 = await watch()
  verdict(`case 2 (${kind}): a turn in A with leftover rows of B`, !s2.startedB, { ...s2, rowsLeft: [await rows(c1), await rows(c2)], warnings })
  await stopB(); const again = hold(B); await sleep(20000); await turnInA(); await sleep(15000)
  const left = { rows: [await rows(c1), await rows(c2)], refs: [refsInB(one), refsInB(two)] }
  verdict(`case 3 (${kind}): B runs again, a turn in A`, left.rows.flat().length === 0 && left.refs.join() === '0,0', { ...left, warnings }); again.kill()
})

for (const nth of [1, 2]) await guarded(`case 6 call ${nth}`, async () => {
  const p = `/home/u/qarw/six-${nth}`, c = `chat-six-${nth}`; const up = hold(B); await sleep(2000); make(B, p); await sleep(18000); await capture(c, 'i', unc(B, p), B)
  // Every Git call in B says so on the C: drive, then takes 3 s more.
  rmSync(CALLS, { force: true }); sh(B, `mv /usr/bin/git /usr/bin/git.real; printf '#!/bin/sh\\necho "$(date +%%T.%%3N) $*" >> /mnt/c/qarw/calls.txt\\nsleep 3\\nexec /usr/bin/git.real "$@"\\n' > /usr/bin/git; chmod 755 /usr/bin/git`, { user: 'root' })
  warnings = []; const del = cleaner.deleteSessionCheckpoints(c); const t = performance.now(); while (calls().length < nth && performance.now() - t < 40000) await sleep(100)
  const seen = calls().length; await sleep(700); await wsl('--terminate', B); const after = await watch(); await Promise.race([del, sleep(20000)]); const all = calls(), r = await rows(c)
  if (seen < nth) verdict(`case 6: B ends during Git call ${nth}`, null, { why: 'that call never came', all, warnings }); else verdict(`case 6: B ends during Git call ${nth} of a clean-up (a stated limit)`, 'info', { ...after, gitCalls: all, rowsLeft: r, warnings })
  up.kill(); await wsl('--terminate', B); sh(B, 'mv -f /usr/bin/git.real /usr/bin/git', { user: 'root' })
})

// The chat is deleted while its checkpoint is being taken, and B stops before that ends.
for (const nth of [2, 5]) await guarded(`case 10 call ${nth}`, async () => {
  const p = `/home/u/qarw/ten-${nth}`, c = `chat-ten-${nth}`, up = hold(B); await sleep(2000); make(B, p); await sleep(18000)
  rmSync(CALLS, { force: true }); sh(B, `mv /usr/bin/git /usr/bin/git.real; printf '#!/bin/sh\\necho "$(date +%%T.%%3N) $*" >> /mnt/c/qarw/calls.txt\\nsleep 1\\nexec /usr/bin/git.real "$@"\\n' > /usr/bin/git; chmod 755 /usr/bin/git`, { user: 'root' })
  warnings = []; let ended = false; const cap = service.captureTurnBaseline({ sessionId: c, itemId: 'i', cwd: unc(B, p), wslDistro: B }).then(() => 'ended', (e) => 'threw ' + e.message).finally(() => { ended = true }), t = performance.now(); while (calls().length < nth && !ended && performance.now() - t < 60000) await sleep(100)
  const seen = calls().length, early = ended, atDelete = await rows(c), del = cleaner.deleteSessionCheckpoints(c); await sleep(700); const cut = !ended; await wsl('--terminate', B); const result = await Promise.race([cap, sleep(60000).then(() => 'still going after 60 s')]); await Promise.race([del, sleep(20000)]); const after = await rows(c), startedAgain = await isUp(B), said = warnings
  up.kill(); await wsl('--terminate', B); sh(B, 'mv -f /usr/bin/git.real /usr/bin/git', { user: 'root' }); const again = hold(B); await sleep(20000); await turnInA(); await sleep(15000); const left = { rows: await rows(c), refs: refsInB(p) }; again.kill()
  const name = `case 10: the chat is deleted during Git call ${nth} of its capture, B stops before the end`, more = { atDelete, capture: result, rowAfterStop: after, startedAgain, laterTurnInA: left, gitCalls: calls().slice(0, nth + 1), warnings: said }
  verdict(name, seen < nth || early || !cut ? null : !after.includes('ready') && !left.rows.length && left.refs === 0, more)
})

await guarded('case 7', async () => {
  const p = `/mnt/c/qarw/seven-${BUILD}`, W = `C:\\qarw\\seven-${BUILD}-wt`, c = 'chat-seven', refs = () => sh(A, `git -C ${q(p)} for-each-ref --format='%(refname)' refs/orca/checkpoints/`).trim().split('\n').filter(Boolean).length
  const reg = (...a) => spawnSync('reg.exe', a, { encoding: 'utf8', env }), LX = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss', key = reg('query', LX, '/s', '/f', B, '/d', '/e').stdout.split(/\r?\n/).find((x) => x.startsWith('HKEY')), rename = (n) => reg('add', key, '/v', 'DistributionName', '/t', 'REG_SZ', '/d', n, '/f').status
  sh(A, "git config --global --replace-all safe.directory '*'"); const up = hold(B); await sleep(2000); sh(B, `rm -rf ${q(p)} ${q(p + '-wt')}`); make(B, p); sh(B, `cd ${q(p)}; git worktree prune; git worktree add -q ${q(p + '-wt')} -b wt; echo edited > ${q(p + '-wt')}/a.txt`); make(B, '/home/u/qarw/prime'); await sleep(16000)
  await capture(c, 'i', W, B); await capture('chat-prime', 'i', unc(B, '/home/u/qarw/prime'), B); const had = refs(); sh(B, `rm -rf ${q(p + '-wt')}`)
  // This clean-up asks for the running distros; its answer, "B runs", is used again for 15 s.
  await cleaner.deleteSessionCheckpoints('chat-prime'); warnings = []; const renamed = rename(B + '-away'), broken = spawnSync('wsl.exe', ['-d', B, '--exec', 'true'], { env }).status
  await cleaner.deleteSessionCheckpoints(c); const row = await rows(c), now = refs(), warned = warnings; rename(B); const works = spawnSync('wsl.exe', ['-d', B, '--exec', 'true'], { env }).status
  if (had !== 1 || renamed !== 0 || (broken >>> 0) !== 4294967295 || works !== 0) { up.kill(); return verdict('case 7', null, { had, renamed, broken, works, key }) }
  verdict('case 7: wsl.exe cannot start B while it counts as running, worktree on C: deleted', row.join() === 'deleting' && now === 1, { wslExit: broken, row, refsBefore: had, refsAfter: now, warnings: warned })
  await sleep(75000); await turnInA(); await sleep(15000); const row2 = await rows(c), end = refs(); verdict('case 7: B works again, a turn in A after the retry delay', row2.length === 0 && end === 0, { row: row2, refs: end, warnings }); up.kill()
})

await guarded('case 8', async () => {
  const p = '/home/u/qarw/mapped', c = 'chat-mapped', L = 'Z:', net = (...a) => { const r = spawnSync('net.exe', ['use', ...a], { encoding: 'utf8', env }); return `exit ${r.status} ${(r.stdout + r.stderr).trim().replace(/\s+/g, ' ')}` }
  const up = hold(B); await sleep(2000); make(B, p); const mapped = net(L, `\\\\wsl.localhost\\${B}`, '/persistent:no'); await sleep(16000)
  try {
    if (!existsSync(`${L}\\home\\u\\qarw\\mapped\\a.txt`)) throw new Error('SETUP: Z: does not show B: ' + mapped)
    await captureOnLetter(c, 'i', p, `${L}\\home\\u\\qarw\\mapped`); const had = refsInB(p); await debt(c); await lookUp(`${L}\\home\\u\\qarw\\mapped`); up.kill(); await stopB()
    const control = await watch(30000); verdict('case 8 control: B stopped, Z: mapped to it, no Orca code runs', control.startedB ? 'info' : true, control)
    if (control.startedB) await stopB()
    const t0 = Date.now(); await turnInA(); const s = await watch(), row = await rows(c); if (s.startedB) touched(t0); verdict('case 8 (constructed row): a turn in A with a leftover row on Z:, mapped to B', control.startedB ? null : !s.startedB && row.join() === 'deleting', { ...s, row, refsBefore: had, mapped, warnings })
    await stopB(); const again = hold(B); await sleep(20000); await turnInA(); await sleep(15000); const left = await rows(c), refs = refsInB(p); verdict('case 8 (constructed row): B runs again, a turn in A', !left.length && refs === 0, { row: left, refs, warnings })
    if (left.length) { await sleep(65000); await turnInA(); await sleep(15000); verdict('case 8 (constructed row): the same after the retry delay', !(await rows(c)).length && refsInB(p) === 0, { row: await rows(c), refs: refsInB(p), warnings }) } again.kill()
  } finally { log(`remove Z: ${net(L, '/delete', '/y')}`); up.kill() }
})

await guarded('case 9', async () => {
  const p = '/home/u/qarw/mapdel', z = 'Z:\\home\\u\\qarw\\mapdel', c = 'chat-mapdel', net = (...a) => { const r = spawnSync('net.exe', ['use', ...a], { encoding: 'utf8', env }); return `exit ${r.status} ${(r.stdout + r.stderr).trim().replace(/\s+/g, ' ')}` }
  const up = hold(B); await sleep(2000); make(B, p); const mapped = net('Z:', `\\\\wsl.localhost\\${B}`, '/persistent:no'); await sleep(16000)
  try {
    if (!existsSync(z + '\\a.txt')) throw new Error('SETUP: Z: does not show B: ' + mapped)
    await captureOnLetter(c, 'one', p, z); await captureOnLetter(c, 'two', p, z); const had = refsInB(p), before = await rows(c); await lookUp(z); up.kill(); await stopB()
    if (had !== 2 || before.join() !== 'ready,ready') throw new Error(`SETUP: refs ${had}, rows ${before}`)
    const idle = await watch(); verdict('case 9 control 1: Z: mapped to stopped B, no Orca code runs', idle.startedB ? 'info' : true, idle); if (idle.startedB) await stopB()
    await turnInA(); const plain = await watch(); verdict('case 9 control 2: a turn in A, no chat deleted', plain.startedB ? 'info' : true, { ...plain, rows: await rows(c) }); if (plain.startedB) await stopB()
    warnings = []; const t0 = Date.now(), t = performance.now(), del = service.deleteSessionCheckpoints(c).then(() => Math.round(performance.now() - t)), s1 = await watch(), deleteMs = await del, r1 = await rows(c), seenB = s1.startedB && touched(t0), kept = (r) => r.length === 2 && r.every((x) => x === 'deleting')
    verdict('case 9 (constructed rows) step 1: the chat on Z: is deleted while B is stopped', idle.startedB ? null : !s1.startedB && kept(r1), { ...s1, deleteMs, rows: r1, warnings })
    if (s1.startedB || await isUp(B)) await stopB()
    await turnInA(); const s2 = await watch(), r2 = await rows(c); verdict('case 9 (constructed rows) step 2: then a turn in A', idle.startedB || plain.startedB || !r1.length ? null : !s2.startedB && kept(r2), { ...s2, rowsBefore: r1, rows: r2, warnings })
    await stopB(); const again = hold(B); await sleep(20000); await turnInA(); await sleep(15000); const r3 = await rows(c), refs = refsInB(p)
    verdict('case 9 (constructed rows) step 3: B runs again, a turn in A', !r2.length ? null : !r3.length && refs === 0, { rowsBefore: r2, rows: r3, refsBefore: had, refs, warnings }); if (r3.length) { await sleep(65000); await turnInA(); await sleep(15000); const r4 = await rows(c), later = refsInB(p); verdict('case 9 (constructed rows) step 3 after the retry delay', !r4.length && later === 0, { rows: r4, refs: later, warnings }) } again.kill()
  } finally { log(`remove Z: ${net('Z:', '/delete', '/y')}`); up.kill() }
})

await guarded('just stopped', async () => {
  const p = '/home/u/qarw/just', c = 'chat-just', up = hold(B); await sleep(2000); make(B, p); await sleep(18000); await capture(c, 'i', unc(B, p), B); up.kill(); await wsl('--terminate', B); await sleep(1000)
  warnings = []; const del = cleaner.deleteSessionCheckpoints(c), s = await watch(); await del; verdict('extra: the chat is deleted 1 s after B stopped outside Orca (a stated limit)', 'info', { ...s, rowsLeft: await rows(c), warnings })
})

await guarded('case 5', async () => {
  const p = '/home/u/qarw/five', win = `/mnt/c/qarw/five-${BUILD}`, up = hold(B); await sleep(2000); make(B, p); make(B, win); await sleep(18000); await capture('chat-five', 'i', unc(B, p), B); await capture('chat-five-null', 'i', unc(B, p), null); await capture('chat-five-c', 'i', `C:\\qarw\\five-${BUILD}`, B)
  for (const c of ['chat-five', 'chat-five-null', 'chat-five-c']) await debt(c); up.kill(); await wsl('--terminate', B); const u = await wsl('--unregister', B); await sleep(25000); log(`unregister ${B}: exit ${u.code}, now ${(await wsl('-l', '-q')).lines}`)
  let threw = null; await turnInA().catch((e) => (threw = String(e))); await sleep(15000); const left = { distroFolder: await rows('chat-five'), distroFolderNull: await rows('chat-five-null'), driveFolder: await rows('chat-five-c') }
  verdict('case 5: B is unregistered, a turn in A', !threw && !warnings.length && !left.distroFolder.length && !left.distroFolderNull.length && left.driveFolder.length === 1, { ...left, threw, warnings, distros: (await wsl('-l', '-q')).lines })
})
log(`done in ${Math.round((performance.now() - T0) / 1000)} s`); holdA.kill(); process.exit(0)

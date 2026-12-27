// Does a native Windows folder watch report changes on \\wsl.localhost\<distro>? Hosted runner only, throwaway distro, synthetic files.
// node share-watch.mjs <distro> [folder that holds node_modules/@parcel/watcher]
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, watch, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const [distro, pkg] = process.argv.slice(2)
if (process.platform !== 'win32' || !/^[\w.-]+$/.test(distro ?? '')) throw new Error('usage: node share-watch.mjs <distro> [package folder], on Windows')
const env = Object.fromEntries(['SystemRoot', 'windir', 'PATH', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA'].flatMap((n) => (process.env[n] ? [[n, process.env[n]]] : [])).concat([['WSL_UTF8', '1']]))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), at = () => new Date().toISOString().slice(11, 23), say = (o) => console.log(JSON.stringify({ at: at(), ...o }))
const wsl = (...a) => execFileSync('wsl.exe', a, { env, encoding: 'utf8', timeout: 60000, stdio: 'pipe' })
const running = () => { let t = ''; try { t = wsl('--list', '--running', '--quiet') } catch (e) { t = String(e.stdout ?? '') } return t.replaceAll('\0', '').split(/\r?\n/).some((l) => l.trim().toLowerCase() === distro.toLowerCase()) }
const linux = '/home/orca-watch', share = `\\\\wsl.localhost\\${distro}\\home\\orca-watch`
const inside = (s) => wsl('-d', distro, '-u', 'root', '--cd', '/', '--exec', 'sh', '-c', s)
const hold = async () => { const p = spawn('wsl.exe', ['-d', distro, '-u', 'root', '--cd', '/', '--exec', 'sleep', '900'], { env, stdio: 'ignore', windowsHide: true }); p.on('error', (e) => say({ hold: e.message })); await sleep(4000); return p }
const watchers = { 'fs.watch': async (dir, on) => { const w = watch(dir); w.on('change', (type, name) => on({ event: type, file: name ?? null })); w.on('error', (e) => on({ error: e.code ?? e.message })); w.on('close', () => on({ closed: true })); return () => w.close() } }
if (pkg) { try { const p = createRequire(join(pkg, 'x.js'))('@parcel/watcher'); watchers['@parcel/watcher'] = async (dir, on) => { const s = await p.subscribe(dir, (e, l) => { if (e) on({ error: e.message }); for (const x of l ?? []) on({ event: x.type, file: x.path }) }); return () => s.unsubscribe() } } catch (e) { say({ package: 'not loaded', why: e.message }) } }
const fromWindows = (dir) => [
  ['a write from Windows', () => appendFileSync(join(dir, 'one.txt'), 'a\n')],
  ['b append', () => appendFileSync(join(dir, 'one.txt'), 'b\n')],
  ['c temp file renamed over it', () => { writeFileSync(join(dir, 'one.tmp'), 'c\n'); renameSync(join(dir, 'one.tmp'), join(dir, 'one.txt')) }],
  ['d create a second file', () => writeFileSync(join(dir, 'two.txt'), 'd\n')], ['d delete it', () => unlinkSync(join(dir, 'two.txt'))]]
const fromInside = [
  fromWindows(share)[0],
  ['b append from inside', () => inside(`echo b >> ${linux}/one.txt`)],
  ['c temp file renamed over it from inside', () => inside(`echo c > ${linux}/one.tmp && mv ${linux}/one.tmp ${linux}/one.txt`)],
  ['d create a second file from inside', () => inside(`echo d > ${linux}/two.txt`)], ['d delete it from inside', () => inside(`rm ${linux}/two.txt`)]]
async function round(where, kind, dir, cases) {
  let events = [], stop
  const on = (e) => { events.push({ t: Date.now(), ...e }); say({ where, kind, raw: e }) }
  try { stop = await watchers[kind](dir, on) } catch (e) { say({ where, kind, RESULT: 'watch could not start', error: e.code ?? e.message }); return null }
  await sleep(3000); events = []
  for (const [i, [name, act]] of cases.entries()) {
    const n = events.length, t0 = Date.now(); say({ where, kind, doing: name }); let failed = null; try { act() } catch (e) { failed = e.message }
    const done = Date.now(); await sleep(i === cases.length - 1 ? 10000 : 5000); const got = events.slice(n)
    say({ where, kind, RESULT: name, reported: got.some((e) => e.event), events: got.map(({ t, ...e }) => ({ ...e, msAfterStart: t - t0, msAfterDone: t - done })), ...(failed ? { changeFailed: failed } : {}) })
  }
  return { stop, take: () => events.splice(0) }
}
const scratch = mkdtempSync(join(tmpdir(), 'orca-share-watch-'))
try {
  say({ node: process.version, watchers: Object.keys(watchers) })
  for (const kind of Object.keys(watchers)) {
    const c = join(scratch, kind.replace(/\W/g, '')); mkdirSync(c); writeFileSync(join(c, 'one.txt'), 'start\n')
    const control = await round('C: control', kind, c, fromWindows(c)); await control?.stop()
    await hold(); inside(`rm -rf ${linux}; mkdir -p ${linux} && echo start > ${linux}/one.txt && chmod -R a+rwX ${linux}`)
    const r = await round('share', kind, share, fromInside); if (!r) continue
    r.take(); say({ kind, doing: 'wsl --terminate with the watch open', runningBefore: running() }); wsl('--terminate', distro); const t0 = Date.now(), seen = []
    while (Date.now() - t0 < 60000) { await sleep(5000); const up = running(); if (seen.at(-1)?.up !== up) seen.push({ s: Math.round((Date.now() - t0) / 1000), up }) }
    say({ kind, RESULT: 'after terminate, 60 s', watch: r.take().map(({ t, ...e }) => ({ ...e, ms: t - t0 })), distroRunning: seen }); await Promise.race([Promise.resolve(r.stop()).catch((e) => say({ stop: e.message })), sleep(5000)])
    say({ kind, 'running 0 s after the watch was closed': running() })
  }
} catch (e) { say({ FAILED: e.message }); process.exitCode = 2 } finally {
  try { rmSync(scratch, { recursive: true, force: true }) } catch {}
  try { inside(`rm -rf ${linux}`); wsl('--terminate', distro) } catch {}
  process.exit()
}

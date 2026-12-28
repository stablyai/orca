// LAB ONLY: the adhoc installer, W1 of lab/adhoc/rule.txt.
import * as fs from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import * as L from './lib.mjs'
const { say, check, need, sleep, j, Orca, newProfile, APP, RUNTIME, procs, until } = L
const HOSTS = join(process.env.LOCALAPPDATA, 'Orca', 'daemon-host-profiles')
const mine = () =>
  procs().filter((p) =>
    [APP, HOSTS].some((d) => (p.exe ?? '').toLowerCase().startsWith(d.toLowerCase()))
  )
for (const open of [true, false]) {
  const tag = open ? 'app open' : 'app closed'
  const ok = await check(`${tag}: silent install`, () => {
    const r = L.install(process.env.SETUP)
    need(r.exit === 0 && r.version === process.env.NEW, j(r))
    need(fs.existsSync(RUNTIME), 'no bundled runtime')
    return r
  })
  if (!ok) {
    break
  }
  const o = new Orca(newProfile('node'))
  for (const c of ['stable', 'next']) {
    fs.writeFileSync(
      join(o.ud, `bun-aot-policy-v2-${c}.json`),
      JSON.stringify({
        revision: 9000,
        rolloutPercent: 0,
        platforms: { darwin: 100, 'darwin-pre-14.6': 100, linux: 100, win32: 100 }
      })
    )
  }
  await check(`${tag}: starts, terminals answer, helpers run from its own folder`, async () => {
    await o.open()
    const shells = []
    for (const s of ['powershell.exe', 'cmd.exe']) {
      shells.push((await o.create(s)).promptMs)
    }
    say('status', j(await o.page.evaluate(() => window.api.app.bunAotRuntime.getStatus())))
    say('signature of the runtime', j(L.signature(RUNTIME)))
    // Windows starts its Bun helper for the session scan only, so ask for one.
    say('scan', j(await o.rpc('aiVault.listSessions', { force: true, limit: 5 }, 60000).catch((e) => String(e)), 300))
    const bun = await until(
      'a Bun helper',
      () => {
        const l = procs().filter((p) => /orca-runtime/i.test(p.name))
        return l.length > 0 && l
      },
      60000,
      500
    ).catch((e) => {
      throw new Error(`${e.message}: ${j([...new Set(procs().filter((p) => /orca/i.test(p.exe ?? '')).map((p) => `${p.exe} ${(p.cmd ?? '').slice(0, 160)}`))], 3000)}`)
    })
    const paths = [...new Set(bun.map((p) => p.exe))]
    need(
      paths.every((p) => p.toLowerCase() === RUNTIME.toLowerCase()),
      j(paths)
    )
    await sleep(20000)
    const dir = join(o.ud, 'runtime')
    const downloaded = fs.existsSync(dir)
      ? fs.readdirSync(dir, { recursive: true }).filter((f) => /orca-runtime.*\.exe/i.test(f))
      : []
    need(downloaded.length === 0, `downloaded: ${j(downloaded)}`)
    return { windowMs: o.windowMs, shells, daemon: o.daemon().kind, bun: bun.length, paths }
  })
  say('log', j(o.log.split('\n').filter((l) => /bun|aot|runtime/i.test(l)).slice(0, 12), 3000))
  if (!open) {
    say('quit', j(await o.quit()))
  }
  await check(`${tag}: uninstall leaves nothing running`, async () => {
    const un = fs.readdirSync(APP).find((f) => /^Uninstall.*\.exe$/i.test(f))
    const before = mine().map((p) => p.name)
    need(before.length > 0, 'void: nothing was running')
    const r = spawnSync(join(APP, un), ['/S'], { timeout: 300000 })
    // The uninstaller copies itself away and goes on after it returns.
    await until('all processes end', () => mine().length === 0, 120000, 1000).catch(() => {})
    await until('the folder is gone', () => !fs.existsSync(HOSTS), 60000, 1000).catch(() => {})
    const left = mine().map((p) => p.exe)
    need(left.length === 0, `left running: ${j(left)}`)
    need(!fs.existsSync(HOSTS), 'daemon-host-profiles is still there')
    need(!fs.existsSync(L.EXE), 'Orca.exe is still there')
    return { exit: r.status, before }
  })
  o.destroy()
  await sleep(3000)
}
say(`${L.tally.good} passed, ${L.tally.bad} failed`)
process.exit(L.tally.bad ? 1 : 0)

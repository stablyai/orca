// LAB ONLY. Whole-app memory of Orca on Windows, Node and Bun terminal daemon side by side. Rule: RULE.md
import { spawn, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import { join } from 'node:path'
import {
  LAB,
  Orca,
  check,
  install,
  j,
  need,
  newProfile,
  procs,
  ps,
  say,
  sleep,
  tree,
  until
} from './lib.mjs'

const TRIAL = process.env.TRIAL === 'true'
const RUNNER = Number(process.env.RUNNER)
const TERMINALS = Number(process.env.TERMINALS)
const REST = TRIAL ? 90_000 : 390_000
const OUT = 'C:\\wd3\\out'
const FLOOD = join(LAB, 'flood.txt')
const DIR = import.meta.dirname
fs.mkdirSync(OUT, { recursive: true })
setTimeout(() => {
  say('FAIL the job ran out of time')
  process.exit(3)
}, 52 * 60_000).unref()

const ARMS = (process.env.ARMS || 'node bun node2 bun2').split(' ')
const order = ARMS.map((_, i) => ARMS[(i + RUNNER) % ARMS.length])
const kind = (arm) => (arm.startsWith('bun') ? 'bun' : 'node')
const rows = []
const keep = (v) => {
  rows.push(v)
  fs.writeFileSync(join(OUT, 'rows.json'), JSON.stringify(rows))
  const { files, procs: all, ...short } = v
  say('ROW', j({ ...short, processes: all?.length, files: files?.slice(0, 6) }, 2500))
}
const MB = (pages) => Math.round((pages * 4096 * 10) / 1048576) / 10
const powershell = (file, args) => {
  const r = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(DIR, file), ...args],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 180_000,
      maxBuffer: 1 << 28
    }
  )
  need(r.status === 0, `${file}: ${r.status} ${r.stderr.slice(-1200)}`)
  return r.stdout.trim()
}
const machine = () =>
  JSON.parse(
    ps(
      `Get-CimInstance Win32_PerfRawData_PerfOS_Memory | select CommittedBytes,AvailableBytes,StandbyCacheNormalPriorityBytes,StandbyCacheReserveBytes,ModifiedPageListBytes | ConvertTo-Json -Compress`
    )
  )

const isShell = (p) => /^(cmd|powershell|pwsh)\.exe$/i.test(p.name)
/** Every process of this Orca: the app's own tree, the daemon, its terminal host, their helpers and console hosts. */
const family = (x, all) => {
  const all2 = [...tree(all, x.o.main), ...x.o.family(all)]
  const key = x.o.ud.toLowerCase()
  all2.push(...all.filter((p) => /orca/i.test(p.name) && (p.cmd ?? '').toLowerCase().includes(key)))
  return [...new Map(all2.map((p) => [p.pid, p])).values()]
}
const role = (p, daemon) => {
  if (p.pid === daemon) {
    return 'daemon'
  }
  const child = /--orca-internal-child[= ]"?([\w-]+)/.exec(p.cmd ?? '')?.[1]
  const type = /--type=([\w-]+)/.exec(p.cmd ?? '')?.[1]
  const sub = /--utility-sub-type=([\w.]+)/.exec(p.cmd ?? '')?.[1]
  return `${p.name}${child ? ` ${child}` : ''}${type ? ` ${type}` : ''}${sub ? ` ${sub}` : ''}`
}
const right = (x, all = procs()) => {
  const d = x.o.daemon(all)
  need(d.kind === kind(x.arm) && d.live === 1, `daemon ${j(d)}, wanted ${x.arm}`)
  const markers = join(x.o.ud, 'runtime', 'bun-aot-failures')
  const seen = fs.existsSync(markers) ? fs.readdirSync(markers) : []
  need(!seen.length, `failure markers ${j(seen)}`)
  return d
}
const read = async (x, when) => {
  const all = procs()
  const d = right(x, all)
  const own = family(x, all)
  const shells = own.filter(isShell).length
  need(shells === TERMINALS, `${shells} shells, wanted ${TERMINALS}`)
  const list = own.filter((p) => !isShell(p))
  const r = JSON.parse(powershell('pages.ps1', ['-Pids', list.map((p) => p.pid).join(',')]))
  const mine = r.procs.map((q) => {
    const p = list.find((y) => y.pid === q.pid)
    return {
      pid: q.pid,
      role: role(p, d.pid),
      priv: MB(q.priv),
      shared: MB(q.shared),
      commit: MB(q.commit),
      handles: q.handles
    }
  })
  const sum = (key, l = mine) => Math.round(l.reduce((s, p) => s + p[key], 0) * 10) / 10
  const files = r.files.map(([n, c]) => [n, MB(c)]).toSorted((a, b) => b[1] - a[1])
  const windows = files.filter(([n]) => /\/windows\//i.test(n)).reduce((s, [, m]) => s + m, 0)
  const fileMb = files.reduce((s, [, m]) => s + m, 0)
  const v = {
    runner: RUNNER,
    terminals: TERMINALS,
    arm: x.arm,
    when,
    place: order.indexOf(x.arm),
    pid: d.pid,
    exe: d.exe,
    app: Math.round((sum('priv') + fileMb + MB(r.anon)) * 10) / 10,
    priv: sum('priv'),
    fileOnce: Math.round(fileMb * 10) / 10,
    windowsFiles: Math.round(windows * 10) / 10,
    otherShared: MB(r.anon),
    commit: sum('commit'),
    handles: sum('handles'),
    daemon: mine.find((p) => p.pid === d.pid),
    procs: mine,
    files: files.slice(0, 60)
  }
  keep(v)
  return v
}

const inst = install(process.env.SETUP)
need(inst.exit === 0, j(inst))
say(
  'installed',
  j(inst),
  'order',
  order,
  'protection',
  ps('(Get-MpComputerStatus).RealTimeProtectionEnabled')
)
need(ps('(Get-MpComputerStatus).RealTimeProtectionEnabled') === 'True', 'Defender is off')
fs.writeFileSync(
  FLOOD,
  Array.from(
    { length: 105_000 },
    (_, i) => `${i} \x1b[3${i % 8}m${'abcdefghij'.repeat(8)}\x1b[0m`
  ).join('\r\n')
)

spawn(
  'powershell.exe',
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(DIR, 'sampler.ps1'), '-Out', join(OUT, 'sampler.jsonl')],
  { windowsHide: true, stdio: 'ignore' }
).unref()
const open = []
for (const arm of order) {
  const o = new Orca(newProfile(kind(arm), { terminalWindowsShell: 'cmd.exe' }))
  const x = { o, arm, ts: [] }
  open.push(x)
  await check(`${arm}: opened`, async () => {
    const made = spawnSync(process.execPath, [join(DIR, 'history.mjs'), join(o.ud, 'home')], {
      encoding: 'utf8'
    })
    need(made.status === 0, made.stderr)
    await o.open()
    for (let i = 0; i < TERMINALS; i++) {
      x.ts.push(await o.create('cmd.exe', 90_000))
    }
    x.at = Date.now()
    right(x)
    x.good = true
  })
}
const good = () => open.filter((x) => x.good)
const each = async (when, from) => {
  for (const x of good()) {
    await sleep(Math.max(0, x[from] + REST - Date.now()))
    x.good = !!(await check(`${x.arm} ${when}`, () => read(x, when)))
  }
}
await each('rest', 'at')
for (const x of good()) {
  x.good = !!(await check(`${x.arm} output`, async () => {
    const rounds = Math.max(1, Math.round(10 / TERMINALS))
    for (let i = 0; i < rounds; i++) {
      for (const t of x.ts) {
        await t.send(`type ${FLOOD}`)
      }
      await sleep(500)
      for (const t of x.ts) {
        await t.answers(300_000)
      }
    }
    x.worked = Date.now()
    return { megabytes: Math.round((fs.statSync(FLOOD).size * rounds * TERMINALS) / 1e6) }
  }))
}
await each('output', 'worked')
for (const x of good()) {
  x.good = !!(await check(`${x.arm} helpers`, async () => {
    // The app's own calls, as its Usage and History pages make them.
    const go = () =>
      x.o.page.evaluate(() =>
        Promise.allSettled([
          window.api.claudeUsage
            .setEnabled({ enabled: true })
            .then(() => window.api.claudeUsage.refresh({ force: true })),
          window.api.codexUsage
            .setEnabled({ enabled: true })
            .then(() => window.api.codexUsage.refresh({ force: true })),
          window.api.aiVault.listSessions({ limit: 200, force: true })
        ]).then((r) => r.map((y) => `${y.status} ${y.reason?.message ?? ''}`))
      )
    const calls = await go()
    need(
      calls.every((c) => c.startsWith('fulfilled')),
      j(calls)
    )
    await sleep(20_000)
    await go()
    await sleep(40_000)
    const v = await read(x, 'helpers')
    const helpers = v.procs.filter((p) => /^orca-runtime\S* /i.test(p.role)).map((p) => p.role)
    need(helpers.length >= 2, `helpers: ${j(v.procs.map((p) => p.role))}`)
    return helpers
  }))
}
// A check by the machine's own counters: what comes back when one Orca closes with its daemon.
for (const x of open.toReversed()) {
  await check(`${x.arm} closed`, async () => {
    const before = machine()
    await x.o.quit()
    await x.o.stopDaemons()
    await sleep(5000)
    const after = machine()
    keep({
      runner: RUNNER,
      terminals: TERMINALS,
      arm: x.arm,
      when: 'closed',
      whole: !!x.good,
      commitBack: Math.round((before.CommittedBytes - after.CommittedBytes) / 104857.6) / 10,
      availableBack: Math.round((after.AvailableBytes - before.AvailableBytes) / 104857.6) / 10
    })
  })
  x.o.destroy()
}
await until('rows', () => rows.length > 0, 1000)
say('END', `${good().length} of ${ARMS.length} arms whole`)
process.exit(good().length === ARMS.length ? 0 : 1)

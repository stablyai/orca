/* Lab script, never merged. */
/* lab/cells/RULE.md, window part: one session of one build. */
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import * as d from './drive.mjs'
const { step, run, sleep } = d,
  F = { fatal: true },
  q = (ms) => sleep(process.env.TRIAL ? ms / 10 : ms)
const cdp = async (f) => {
  const c = await d.app.page.context().newCDPSession(d.app.page)
  try {
    return await f(c)
  } finally {
    await c.detach().catch(() => {})
  }
}
const heap = () =>
  cdp(async (c) =>
    Object.fromEntries(
      Object.entries(await c.send('Runtime.getHeapUsage')).map(([k, v]) => [
        k,
        Math.round(v / 104857.6) / 10
      ])
    )
  )
const collect = () =>
  cdp(async (c) => {
    for (let i = 0; i < 3; i++) {
      await c.send('HeapProfiler.collectGarbage')
      await sleep(1500)
    }
  })
const MAC = process.platform === 'darwin'
// The window's own process while output runs: highest memory seen, and processor time of window and daemon.
const pids = (re) =>
  fs
    .readdirSync('/proc')
    .filter((p) => /^\d+$/.test(p))
    .filter((p) => {
      try {
        return re.test(fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').replaceAll('\0', ' '))
      } catch {
        return false
      }
    })
const anon = (p) => {
  try {
    return +/RssAnon:\s+(\d+)/.exec(fs.readFileSync(`/proc/${p}/status`, 'utf8'))[1] / 1024
  } catch {
    return 0
  }
}
const cpu = (p) => {
  try {
    const f = fs.readFileSync(`/proc/${p}/stat`, 'utf8').split(') ').at(-1).split(' ')
    return (+f[11] + +f[12]) * 10
  } catch {
    return 0
  }
}
const watched = async (f) => {
  const w = pids(/--type=renderer/).sort((a, b) => anon(b) - anon(a))[0],
    s = pids(/worker-thread-child-process-entry|^(?!.*--type=).*--remote-debugging-port/),
    c = () => [cpu(w), s.reduce((t, p) => t + cpu(p), 0)]
  let peak = 0,
    on = true
  const a = c(),
    t = (async () => {
      while (on) {
        peak = Math.max(peak, anon(w))
        await sleep(100)
      }
    })()
  try {
    await f()
  } finally {
    on = false
    await t
  }
  const b = c()
  return { peak: Math.round(peak), window: b[0] - a[0], app: b[1] - a[1], processes: s.length }
}
const linux = (label) => {
  const r = spawnSync('python3', ['-I', `${d.HERE}/../mem/smaps.py`, 'orca'], {
    encoding: 'utf8',
    maxBuffer: 1 << 28
  })
  fs.writeFileSync(`${d.OUT}/smaps-${label}.json`, r.stdout)
  return (re) =>
    Math.round(
      JSON.parse(r.stdout)
        .procs.filter((p) => re.test(p.cmd))
        .reduce(
          (s, p) => s + ['own', 'program', 'files'].reduce((a, g) => a + p[g].Anonymous, 0),
          0
        ) / 1024
    )
}
// macOS counts a process's own, compressed and swapped memory as its footprint.
const macs = () => {
  const ps = spawnSync('/bin/ps', ['axww', '-o', 'pid=,args='], {
    encoding: 'utf8',
    maxBuffer: 1 << 28
  })
    .stdout.split('\n')
    .filter((l) => l.includes('/Applications/Orca.app/Contents/'))
    .map((l) => ({ pid: l.trim().split(' ')[0], cmd: l }))
  return (re) =>
    ps
      .filter((p) => re.test(p.cmd))
      .reduce((s, p) => {
        const m = /Footprint: ([\d.]+) (KB|MB|GB)/i.exec(
          spawnSync('sudo', ['/usr/bin/footprint', '-p', p.pid], { encoding: 'utf8' }).stdout ?? ''
        )
        if (!m) {
          throw new Error(`no footprint for ${p.pid}`)
        }
        return s + Math.round(m[1] * { KB: 1 / 1024, MB: 1, GB: 1024 }[m[2].toUpperCase()])
      }, 0)
}
const read = async (label, n) => {
  const own = MAC ? macs() : linux(label)
  n[label] = {
    renderer: own(/--type=renderer/),
    main: own(
      MAC
        ? /MacOS\/Orca (?!.*--type=).*--remote-debugging-port/
        : /^(?!.*--type=).*--remote-debugging-port/
    ),
    gpu: own(/--type=gpu-process/),
    host: own(/worker-thread-child-process-entry/),
    ...(await heap())
  }
  d.log(label, n[label])
}
d.profile({ optIn: !MAC })
d.policy('node')
await step(
  'five terminals',
  async (n) => {
    await d.start()
    await d.openProject()
    await d.term().waitFor({ timeout: 30000 })
    await sleep(2500)
    await d.clear()
    while ((await d.tabs().count()) < 5) {
      await d.newTerminal()
    }
    await run('true')
    n.drawn = await d.app.page.evaluate(() => ({
      canvases: document.querySelectorAll('.xterm canvas').length,
      rows: document.querySelectorAll('.xterm-rows > div').length
    }))
    n.gl = await d.app.page.evaluate(() => {
      const g = document.createElement('canvas').getContext('webgl2')
      const i = g?.getExtension('WEBGL_debug_renderer_info')
      const v = g ? g.getParameter(i ? i.UNMASKED_RENDERER_WEBGL : g.RENDERER) : 'none'
      g?.getExtension('WEBGL_lose_context')?.loseContext()
      return v
    })
    n.frames = await d.app.page.evaluate(async () => {
      let c = 0,
        on = true
      const f = () => {
        c++
        if (on) {
          requestAnimationFrame(f)
        }
      }
      requestAnimationFrame(f)
      await new Promise((r) => setTimeout(r, 1000))
      on = false
      return [c, document.visibilityState]
    })
    n.version = await d.api('window.api.updater?.getVersion?.() ?? null').catch(() => null)
    if (
      process.env.GPU !== 'auto' &&
      (process.env.GPU === '1') !== (n.drawn.canvases > 0 && n.drawn.rows === 0)
    ) {
      throw new Error(`wrong renderer ${JSON.stringify(n.drawn)}`)
    }
  },
  F
)
const normal = () =>
  step(
    'memory in normal use',
    async (n) => {
      await q(60000)
      await read('idle', n)
      const T = Date.now(),
        at = (ms) => sleep(Math.max(0, T + (process.env.TRIAL ? ms / 4 : ms) - Date.now()))
      n.during = await watched(async () => {
        for (let i = 0; i < 60; i++) {
          await at(i * 20000)
          if (i && i % 6 === 0) {
            await read(`use${i / 3}`, n)
          }
          await d.pick(i % 4)
          const lines = i % 6 === 5 ? 30000 : 3000
          await run(
            `for i in $(seq ${lines}); do printf '\\033[3%dm%06d %073d\\033[0m\\n' $((i%7+1)) $i $i; done`,
            60000
          )
        }
      })
      await at(1200000)
      await read('use20', n)
      await q(60000)
      await read('work60', n)
      await q(330000)
      await read('work390', n)
      await collect()
      await read('live', n)
    },
    F
  )
const flood = () =>
  step(
    'memory',
    async (n) => {
      await q(60000)
      await read('idle', n)
      n.out = []
      n.during = await watched(async () => {
        for (let i = 0; i < 3; i++) {
          const t = Date.now()
          await run('seq 1 1000000', 60000)
          n.out.push(Date.now() - t)
        }
        await run(
          `for i in $(seq 100000); do printf '\\033[3%dm%06d\\033[0m \\033[36m%040d\\033[0m\\n' $((i%7+1)) $i $i; done`,
          60000
        )
      })
      await q(10000)
      await read('work10', n)
      await q(50000)
      await read('work60', n)
      await q(330000)
      await read('work390', n)
      await collect()
      await read('live', n)
    },
    F
  )
await (process.env.NORMAL === '1' ? normal() : flood())
await d.quit().catch(() => {})

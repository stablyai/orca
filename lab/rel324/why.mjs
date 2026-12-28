/* oxlint-disable eslint/curly, eslint/no-unused-vars, eslint/max-lines -- throwaway lab script, never merged */
/* lab/why/METHOD.md: one session of one build in one mode. */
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
const read = async (label, n) => {
  const r = spawnSync('python3', ['-I', `${d.HERE}/../mem/smaps.py`, 'orca'], {
    encoding: 'utf8',
    maxBuffer: 1 << 28
  })
  fs.writeFileSync(`${d.OUT}/smaps-${label}.json`, r.stdout)
  const own = (re) =>
    Math.round(
      JSON.parse(r.stdout)
        .procs.filter((p) => re.test(p.cmd))
        .reduce(
          (s, p) => s + ['own', 'program', 'files'].reduce((a, g) => a + p[g].Anonymous, 0),
          0
        ) / 1024
    )
  n[label] = {
    renderer: own(/--type=renderer/),
    main: own(/--remote-debugging-port/),
    ...(await heap()),
    page: await d.app.page.evaluate(() => Math.round(performance.now()))
  }
  d.log(label, n[label])
}
const spaces = async (label, n) => {
  const c = await d.app.browser.newBrowserCDPSession()
  try {
    const ev = []
    c.on('Tracing.dataCollected', (e) => ev.push(...e.value))
    const done = new Promise((r) => c.once('Tracing.tracingComplete', r))
    await c.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: {
        includedCategories: ['disabled-by-default-memory-infra'],
        excludedCategories: ['*'],
        memoryDumpConfig: { triggers: [] }
      }
    })
    const g = await c.send('Tracing.requestMemoryDump', {
      deterministic: false,
      levelOfDetail: 'detailed'
    })
    await c.send('Tracing.end')
    await Promise.race([done, sleep(60000)])
    const out = {}
    for (const e of ev)
      for (const [k, v] of Object.entries(e.args?.dumps?.allocators ?? {}))
        if (
          /^(v8|blink_gc|partition_alloc|malloc|cc|skia|font_caches|web_cache)\b/.test(k) &&
          k.split('/').length <= 5
        ) {
          const s = Number.parseInt(v.attrs?.size?.value ?? '0', 16)
          if (s > 262144) (out[e.pid] ??= {})[k] = +(s / 1048576).toFixed(1)
        }
    fs.writeFileSync(`${d.OUT}/spaces-${label}.json`, JSON.stringify(out, null, 1))
    n[`spaces-${label}`] = `${g.success} ${ev.length}`
  } catch (e) {
    n[`spaces-${label}`] = String(e).slice(0, 200)
  } finally {
    await c.detach().catch(() => {})
  }
}
/* still: the cursor's page animation is off. animated: a 1 s step animation on the focused cursor, off after 5 idle minutes, as before #86051. */
const CSS = {
  still: '.xterm .xterm-cursor{animation:none!important}',
  animated:
    '@keyframes lab-blink{50%{outline-color:#123456}}body:not(.lab-idle) .xterm-rows.xterm-focus .xterm-cursor{animation:lab-blink 1s step-start infinite!important}'
}
const mode = () =>
  CSS[process.env.MODE] &&
  d.app.page.evaluate((css) => {
    const s = document.createElement('style')
    s.textContent = css
    document.head.append(s)
    let t
    const on = () => {
      document.body.classList.remove('lab-idle')
      clearTimeout(t)
      t = setTimeout(() => document.body.classList.add('lab-idle'), 300000)
    }
    on()
    document.addEventListener('keydown', on, true)
  }, CSS[process.env.MODE])
const running = () =>
  d.app.page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.playState === 'running')
      .map((a) =>
        `${a.animationName ?? a.transitionProperty ?? '?'} on ${a.effect?.target?.className}`.slice(
          0,
          120
        )
      )
  )
d.profile()
d.policy('node')
await step(
  'five terminals',
  async (n) => {
    await d.start()
    await d.openProject()
    await d.term().waitFor({ timeout: 30000 })
    await sleep(2500)
    await d.clear()
    while ((await d.tabs().count()) < 5) await d.newTerminal()
    await run('true')
    await mode()
    await d.pick(0)
    await run('true')
    n.animations = await running()
  },
  F
)
await step(
  'memory',
  async (n) => {
    await q(60000)
    await read('idle', n)
    n.out = []
    for (let i = 0; i < 3; i++) {
      const t = Date.now()
      await run('seq 1 1000000', 60000)
      n.out.push(Date.now() - t)
    }
    await q(10000)
    await read('work10', n)
    n.animations10 = await running()
    await q(50000)
    await read('work60', n)
    await q(330000)
    await read('work390', n)
    n.animations = await running()
    await spaces('work390', n)
    await collect()
    await read('live', n)
    await spaces('live', n)
  },
  F
)
await d.quit().catch(() => {})

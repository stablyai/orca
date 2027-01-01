// LAB ONLY, macOS. node steps-watch.mjs <out.json>: what the app runs while it starts, and who uses the processor, until SIGTERM. Looks from outside, 4 times a second.
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { loadavg } from 'node:os'
const out = process.argv[2],
  STEP = /\/codesign |\/bin\/cp |launchctl |plutil |spctl |lsregister /,
  steps = new Map(),
  cpu = new Map(),
  load = []
const seconds = (t) => t.split(/[-:]/).reduce((a, b) => a * 60 + +b, 0)
const ps = () =>
  new Promise((ok) => {
    const p = spawn('/bin/ps', ['axww', '-o', 'pid=,ppid=,time=,args='])
    let s = ''
    p.stdout.on('data', (d) => (s += d))
    p.on('close', () => ok(s))
  })
const from = Date.now()
const save = () => {
  const used = {}
  for (const c of cpu.values()) {
    used[c.name] = (used[c.name] ?? 0) + c.last - c.first
  }
  fs.writeFileSync(
    out,
    JSON.stringify(
      {
        from,
        to: Date.now(),
        steps: [...steps.values()],
        load,
        cpuSeconds: Object.entries(used)
          .filter(([, v]) => v > 0.3)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 25)
          .map(([k, v]) => [k, Math.round(v * 10) / 10])
      },
      null,
      1
    )
  )
}
let over = false
process.on('SIGTERM', () => (over = true))
for (let i = 0; !over; i++) {
  const at = Date.now()
  for (const l of (await ps()).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)
    if (!m) {
      continue
    }
    const [, pid, ppid, time, args] = m,
      t = seconds(time)
    const name = args
      .split(/ (?=-)/)[0]
      .split('/')
      .at(-1)
      .slice(0, 60)
    const key = `${pid} ${name}`
    // A program that appears later has used nothing before.
    const c = cpu.get(key) ?? { name, first: i ? 0 : t }
    c.last = t
    cpu.set(key, c)
    if (STEP.test(`${args} `)) {
      const s = steps.get(key) ?? { pid: +pid, ppid: +ppid, first: at, args: args.slice(0, 400) }
      s.last = at
      s.cpu = t
      steps.set(key, s)
    }
  }
  if (i % 4 === 0) {
    load.push([at - from, Math.round(loadavg()[0] * 100) / 100])
    save()
  }
  await new Promise((r) => setTimeout(r, Math.max(0, 250 - (Date.now() - at))))
}
save()
process.exit(0)

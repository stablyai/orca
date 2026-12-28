// LAB ONLY. node node-pty.mjs <out.jsonl>: Ctrl+C on a terminal whose input is full, by RULE.md
import { appendFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
const require = createRequire(import.meta.url),
  fs = require('node:fs'),
  pty = require('node-pty'),
  OUT = process.argv[2],
  PROMPT = '@@P> '
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const put = (o) => appendFileSync(OUT, `${JSON.stringify(o)}\n`)
const LATE = join(process.cwd(), 'late.py')
writeFileSync(
  LATE,
  `import os, threading, time
def flood():
    while True: os.write(1, b"1234567890123456789\\n" * 50)
threading.Thread(target=flood, daemon=True).start()
time.sleep(1)
while os.read(0, 65536): pass
time.sleep(60)
`
)
const real = fs.writeSync
let watch = null
fs.writeSync = (fd, buffer, offset, length) => {
  if (fd !== watch?.fd) {
    return real(fd, buffer, offset, length)
  }
  const at = performance.now()
  try {
    const n = real(fd, buffer, offset, length)
    watch.taken += n
    if (buffer.subarray(offset, offset + n).includes(3)) {
      watch.ctrlC.push(at)
    }
    return n
  } catch (e) {
    watch.refused[e.code] = (watch.refused[e.code] ?? 0) + 1
    throw e
  }
}
function open() {
  const t = pty.spawn('/bin/bash', ['--noprofile', '--norc', '-i'], {
    cols: 120,
    rows: 40,
    env: {
      PS1: PROMPT,
      PATH: '/usr/bin:/bin',
      TERM: 'xterm-256color',
      BASH_SILENCE_DEPRECATION_WARNING: '1'
    }
  })
  const x = { t, bytes: 0, tail: '', on: null }
  t.onData((d) => {
    x.bytes += d.length
    x.tail = (x.tail + d).slice(-200 - d.length)
    if (x.on && x.tail.includes(PROMPT)) {
      x.on()
    }
  })
  x.prompt = (ms) =>
    new Promise((ok) => {
      x.tail = ''
      const k = setTimeout(() => done(null), ms),
        done = (v) => {
          clearTimeout(k)
          x.on = null
          ok(v)
        }
      x.on = () => done(performance.now())
    })
  x.queue = () => t._writeStream._writeQueue
  return x
}
const LINE = 'abcdefghijklmno\r'
const FILL = {
  empty: async () => {},
  noline: async (x) => x.t.write('a'.repeat(8192)),
  // Whole lines until node-pty has to keep one, so the Ctrl+C is next in its queue.
  full: async (x) => {
    for (let i = 0; i < 20000 && !x.queue().length; i++) {
      x.t.write(LINE)
      if (i % 64 === 63) {
        await sleep(1)
      }
    }
    await sleep(100)
  },
  paste: async (x) => {
    x.t.write(LINE.repeat(512))
    await sleep(100)
  },
  late: async (x) => FILL.full(x)
}
const COUNT = { empty: 200, noline: 50, full: 50, paste: 50, late: 200 }
for (const [name, fill] of Object.entries(FILL)) {
  for (let i = 0; i < COUNT[name]; i++) {
    const x = open()
    watch = { fd: x.t._fd, taken: 0, refused: {}, ctrlC: [] }
    const row = { case: name, i, shell: x.t.pid }
    try {
      if (!(await x.prompt(10000))) {
        throw new Error('no first prompt')
      }
      x.t.write(name === 'late' ? `python3 -S ${LATE}\r` : 'yes 1234567890123456789\r')
      await sleep(name === 'late' ? 350 : 200 + Math.random() * 200)
      await fill(x)
      const before = x.bytes
      await sleep(100)
      Object.assign(row, {
        flood: x.bytes - before,
        group: x.t.getForegroundProcessGroup(),
        waiting: x.queue().length,
        refusedBefore: { ...watch.refused }
      })
      const back = x.prompt(5000),
        t = performance.now()
      x.t.write('\x03')
      const at = await back
      row.takenMs = watch.ctrlC.length ? +(watch.ctrlC[0] - t).toFixed(1) : null
      row.promptMs = at === null ? null : +(at - t).toFixed(1)
      row.ctrlCTaken = watch.ctrlC.length
      row.refused = { ...watch.refused }
      if (at === null) {
        const s = x.t._writeStream,
          b = x.bytes
        row.stillQueued = s._writeQueue.length
        row.retryPlanned = Boolean(s._writeRetry || s._writeSoon)
        await sleep(200)
        row.stillFlooding = x.bytes - b
        row.groupAfter = x.t.getForegroundProcessGroup()
        try {
          row.direct = real(x.t._fd, Buffer.from('\x03'), 0, 1)
        } catch (e) {
          row.direct = e.code
        }
        await sleep(500)
        const c = x.bytes
        await sleep(200)
        row.stoppedByDirect = x.bytes === c
        if (row.groupAfter > 1 && row.groupAfter !== x.t.pid) {
          const w = x.prompt(3000)
          process.kill(-row.groupAfter, 'SIGINT')
          row.stoppedBySignal = (await w) !== null
        }
      }
    } catch (e) {
      row.err = e.message
    }
    put(row)
    const gone = new Promise((r) => x.t.onExit(r))
    x.t.destroy()
    process.kill(x.t.pid, 'SIGKILL')
    await Promise.race([gone, sleep(1000)])
    watch = null
  }
}
process.exit(0)

// LAB ONLY. raw(host, floods, quiet, keys): echo times at the terminal host itself, no server in between.
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const frame = (kind, payload) => {
  const b = Buffer.alloc(5 + payload.length)
  b.writeUInt32BE(payload.length, 0)
  b[4] = kind
  payload.copy(b, 5)
  return b
}
const stat = (p) => {
  const f = readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1].split(' ')
  return (+f[11] + +f[12]) * 10
}
export async function raw(host, floods, quiet, keys, cores = '0-2') {
  const d = mkdtempSync('/tmp/raw-'),
    sock = join(d, 's'),
    token = 'a'.repeat(32)
  writeFileSync(join(d, 't'), `${token}\n`, { mode: 0o600 })
  const h = spawn(
    'taskset',
    ['-c', cores, host, '--listen', sock, '--token-file', join(d, 't'), '--pid-file', join(d, 'p')],
    { stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: '/usr/bin:/bin', HOME: d } }
  )
  let err = ''
  h.stderr.on('data', (x) => (err = (err + x).slice(-500)))
  let s
  try {
    for (let i = 0; ; i++) {
      try {
        s = await new Promise((ok, no) => {
          const c = createConnection(sock)
          c.once('connect', () => ok(c)).once('error', no)
        })
        break
      } catch (e) {
        if (i > 100) {
          throw new Error(`host did not listen: ${err} ${e.message}`)
        }
        await sleep(50)
      }
    }
    s.on('error', () => {})
    const waiting = new Map(),
      onEcho = new Map()
    let bytes = 0,
      frames = 0,
      parts = [],
      have = 0,
      id = 0
    s.on('data', (x) => {
      parts.push(x)
      have += x.length
      let b = parts.length > 1 ? Buffer.concat(parts, have) : parts[0],
        at = 0
      while (b.length - at >= 5 && b.length - at >= 5 + b.readUInt32BE(at)) {
        const n = b.readUInt32BE(at),
          kind = b[at + 4],
          p = b.subarray(at + 5, at + 5 + n)
        at += 5 + n
        if (kind === 0x82) {
          frames++
          bytes += n - 8
          onEcho.get(p.readUInt32BE(0))?.(p.subarray(8))
        } else if (kind === 0x81) {
          const m = JSON.parse(p)
          waiting.get(m.id)?.(m)
          waiting.delete(m.id)
        }
      }
      b = b.subarray(at)
      parts = b.length ? [b] : []
      have = b.length
    })
    const call = async (c) => {
      const me = ++id,
        r = await new Promise((ok, no) => {
          const k = setTimeout(() => no(new Error(`${c.op} got no answer; ${err}`)), 20000)
          waiting.set(me, (m) => {
            clearTimeout(k)
            ok(m)
          })
          s.write(frame(1, Buffer.from(JSON.stringify({ id: me, ...c }))))
        })
      if (r.ok !== true) {
        throw new Error(`${c.op}: ${JSON.stringify(r).slice(0, 200)}`)
      }
    }
    await call({ op: 'hello', token, claimController: false, startBuffered: false })
    const open = (ptyId, file, args) =>
      call({
        op: 'spawn',
        ptyId,
        file,
        args,
        cwd: d,
        env: [
          ['PATH', '/usr/bin:/bin'],
          ['TERM', 'xterm-256color']
        ],
        cols: 120,
        rows: 40
      })
    for (let i = 0; i < quiet; i++) {
      await open(1000 + i, '/bin/sh', ['-c', 'exec cat >/dev/null'])
    }
    for (let i = 0; i < floods; i++) {
      await open(1 + i, '/usr/bin/seq', ['1', '999999999999'])
    }
    await sleep(1500)
    const a = [],
      c0 = stat(h.pid),
      b0 = bytes,
      f0 = frames,
      t0 = performance.now()
    for (let i = 0; i < keys; i++) {
      const pty = 1000 + (i % quiet),
        ch = 97 + (i % 26),
        t = performance.now()
      await new Promise((ok, no) => {
        const k = setTimeout(() => no(new Error(`no echo from ${pty}`)), 20000)
        onEcho.set(pty, (p) => {
          if (p.includes(ch)) {
            clearTimeout(k)
            onEcho.delete(pty)
            ok()
          }
        })
        const w = Buffer.alloc(5)
        w.writeUInt32BE(pty, 0)
        w[4] = ch
        s.write(frame(2, w))
      })
      a.push(+(performance.now() - t).toFixed(2))
      await sleep(10 + Math.random() * 10)
    }
    const ms = performance.now() - t0
    return {
      a,
      hcpu: stat(h.pid) - c0,
      ms: Math.round(ms),
      mbps: +((bytes - b0) / 1e3 / ms).toFixed(1),
      frame: Math.round((bytes - b0) / Math.max(1, frames - f0))
    }
  } finally {
    s?.destroy()
    const gone = new Promise((r) => h.once('exit', r))
    h.kill('SIGKILL')
    await Promise.race([gone, sleep(5000)])
    await sleep(300)
    rmSync(d, { recursive: true, force: true })
  }
}
if (process.argv[1] === import.meta.filename) {
  const [, , host, f, q, k, cores] = process.argv,
    r = await raw(host, +f, +q, +k, cores)
  const s = r.a.toSorted((x, y) => x - y)
  console.log({
    ...r,
    a: s.length,
    p50: s[s.length >> 1],
    p95: s[Math.floor(0.95 * (s.length - 1))]
  })
}

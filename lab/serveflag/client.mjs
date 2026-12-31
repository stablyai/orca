// LAB ONLY. Talks to a server like a paired desktop: opens terminals, types and reads their output.
import { mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { LAB, WINDOWS } from './common.mjs'

const C = createRequire(import.meta.url)('./client.cjs')
const hr = () => Number(process.hrtime.bigint()) / 1e6
/** A link of its own between client and server, see proxy.mjs. */
export async function openLink(ready) {
  const { endpoint } = C.pairedRuntimeConnectionFromOffer(C.decodePairingOffer(ready.pairing.url))
  const child = spawn(process.execPath, [join(LAB, 'proxy.mjs'), new URL(endpoint).port], {
    stdio: ['pipe', 'pipe', 'inherit']
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const { value: port } = await lines.next()
  return {
    port: +port,
    set: async (o) => {
      child.stdin.write(`${JSON.stringify(o)}\n`)
      await lines.next()
    },
    end: () => child.stdin.end()
  }
}
/** Time stamps that stamp.js printed; the last one is the newest line. */
const newest = (text) => {
  const at = text.lastIndexOf('T1', text.length - 14)
  return at === -1 ? 0 : +(/^T(\d{13})/.exec(text.slice(at, at + 14))?.[1] ?? 0)
}
export async function connect(ready, data, port = 0) {
  const meta = JSON.parse(readFileSync(join(data, 'orca-runtime.json'), 'utf8'))
  const local = meta.transports.find((t) => t.kind !== 'websocket')
  const rpc = (method, params = null) =>
    new Promise((ok, no) => {
      const s = createConnection(local.endpoint)
      let b = ''
      s.on('error', no)
      s.on('connect', () =>
        s.write(`${JSON.stringify({ id: '1', authToken: meta.authToken, method, params })}\n`)
      )
      s.on('data', (d) => {
        b += d
        if (!b.endsWith('\n')) {
          return
        }
        const answer = b
          .trim()
          .split('\n')
          .map((x) => JSON.parse(x))
          .find((x) => !x._keepalive)
        if (answer) {
          s.destroy()
          if (answer.ok) {
            ok(answer.result)
          } else {
            no(new Error(`${method} ${JSON.stringify(answer.error)}`))
          }
        }
      })
    })
  const project = join(data, 'project')
  mkdirSync(project, { recursive: true })
  await rpc('repo.add', { path: project, kind: 'folder' })
  const { worktrees } = await rpc('worktree.list', {})
  const worktree = `id:${worktrees.find((w) => (w.path ?? '').includes('project')).id}`
  const streams = new Map()
  let up
  let closed = false
  const opened = new Promise((r) => (up = r))
  const send = (opcode, streamId, payload) =>
    mux.sendBinary(C.encodeTerminalStreamFrame({ opcode, streamId, seq: 0, payload }))
  const ack = (id, s) => {
    clearTimeout(s.timer)
    s.timer = null
    if (s.unacked) {
      send(13, id, C.encodeTerminalStreamJson({ bytes: s.unacked }))
    }
    s.unacked = 0
  }
  const pair = C.pairedRuntimeConnectionFromOffer(C.decodePairingOffer(ready.pairing.url))
  if (port) {
    const url = new URL(pair.endpoint)
    url.hostname = '127.0.0.1'
    url.port = String(port)
    pair.endpoint = url.toString()
  }
  const mux = await C.subscribeRemoteRuntimeTransport(pair, 'terminal.multiplex', {}, 20_000, {
    onResponse: () => up(),
    onError: (e) => console.error('mux', e.message),
    onClose: () => (closed = true),
    onBinary: (b) => {
      const f = C.decodeTerminalStreamFrame(b)
      const s = f && streams.get(f.streamId)
      if (!s) {
        return
      }
      const seen = s.seen
      if (seen) {
        seen.frames[f.opcode] = (seen.frames[f.opcode] ?? 0) + 1
      }
      if (f.opcode === 2) {
        s.image = ''
        seen?.reasons.push(JSON.parse(Buffer.from(f.payload).toString()).reason ?? 'none')
      } else if (f.opcode === 3) {
        s.image += Buffer.from(f.payload).toString('latin1')
        s.onImage?.(s.image)
      } else if (f.opcode === 6) {
        seen?.errors.push(Buffer.from(f.payload).toString())
      }
      if (f.opcode === 1 || f.opcode === 15) {
        s.lastOutput = performance.now()
        s.on?.(f.payload)
        if (s.stamps) {
          s.tail = s.tail.slice(-20) + Buffer.from(f.payload).toString('latin1')
          s.newest = newest(s.tail) || s.newest
        }
        if (seen) {
          seen.bytes += f.payload.length
          if (s.pause && seen.bytes > s.pause.at) {
            seen.held = { from: hr(), at: seen.bytes, unacked: s.unacked }
            const until = performance.now() + s.pause.ms
            s.pause = null
            while (performance.now() < until) {
              // Holds this client still, as a busy machine would.
            }
            seen.held.to = hr()
          }
        }
        s.unacked += f.payload.length
        if (s.unacked > 192 * 1024) {
          ack(f.streamId, s)
        } else {
          s.timer ??= setTimeout(() => ack(f.streamId, s), 4)
        }
      } else if (f.opcode === 4) {
        s.snapped()
        if (s.stamps) {
          s.newest = newest(s.image) || s.newest
          s.tail = ''
        }
      }
    }
  })
  await opened
  let next = 1
  return {
    close: () => mux.close?.(),
    closed: () => closed,
    terminal: async (given, shell) => {
      const terminal =
        given ?? (await rpc('terminal.create', { worktree, ...(shell ? { shell } : {}) })).terminal
      const id = next++
      const s = { unacked: 0, timer: null, image: '', tail: '', terminal }
      const snapped = new Promise((r) => (s.snapped = r))
      streams.set(id, s)
      send(
        9,
        0,
        C.encodeTerminalStreamJson({
          terminal: terminal.handle,
          streamId: id,
          client: { id: `bench${port}`, type: 'desktop' },
          viewport: { cols: 120, rows: 40 },
          capabilities: { ackOutput: 1 }
        })
      )
      await Promise.race([snapped, sleep(5000)])
      if (!given) {
        await sleep(WINDOWS ? 4000 : 500)
      }
      s.ask = () => send(11, id, C.encodeTerminalStreamJson({}))
      /** Counts what arrives from now on. Dropped output shows as an image with this reason. */
      s.count = () => {
        s.seen = { bytes: 0, frames: {}, reasons: [], errors: [] }
        s.where = null
      }
      s.dropped = () => s.seen.reasons.includes('ack-pending-overflow')
      s.type = (t) => send(7, id, C.encodeTerminalStreamText(t))
      /** Text only, unless `images`: after dropped output the end mark comes in a screen image. */
      s.until = (needle, ms = 180_000, images = false) =>
        new Promise((ok, no) => {
          let tail = ''
          const end = () => {
            clearTimeout(timer)
            s.on = null
            s.onImage = null
          }
          const timer = setTimeout(() => {
            end()
            no(new Error(`no ${needle}; tail ${JSON.stringify(tail.slice(-300))}`))
          }, ms)
          s.on = (p) => {
            tail = (tail + Buffer.from(p).toString('latin1')).slice(-600 - p.length)
            if (tail.includes(needle)) {
              end()
              s.where = 'text'
              ok(performance.now())
            }
          }
          s.onImage = (image) => {
            if (images && image.includes(needle)) {
              end()
              s.where = 'image'
              ok(performance.now())
            }
          }
        })
      s.run = (script, ...args) => s.type(`node ${join(LAB, script)} ${args.join(' ')}\r`)
      return s
    }
  }
}

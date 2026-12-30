// LAB ONLY. client.mjs that also counts every kind of frame; for diag.mjs. Talks to a server like a paired desktop: opens terminals, types and reads their output.
import { mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { LAB, WINDOWS } from './common.mjs'

const C = createRequire(import.meta.url)('./client.cjs')
export async function connect(ready, data) {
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
      s.frames[f.opcode] = (s.frames[f.opcode] ?? 0) + 1
      s.lastFrame = performance.now()
      if (f.opcode === 2) {
        s.image = ''
        s.reasons.push(JSON.parse(Buffer.from(f.payload).toString()).reason ?? 'none')
      } else if (f.opcode === 3) {
        s.image += Buffer.from(f.payload).toString('latin1')
        s.onImage?.(s.image)
      } else if (f.opcode === 6) {
        s.errors.push(Buffer.from(f.payload).toString())
      }
      if (f.opcode === 1 || f.opcode === 15) {
        s.bytes += f.payload.length
        s.lastOutput = performance.now()
        if (s.pauseAt && s.bytes > s.pauseAt) {
          s.pauseAt = 0
          const until = performance.now() + s.pauseMs
          while (performance.now() < until) {}
        }
        s.on?.(f.payload)
        s.unacked += f.payload.length
        if (s.unacked > 192 * 1024) {
          ack(f.streamId, s)
        } else {
          s.timer ??= setTimeout(() => ack(f.streamId, s), 4)
        }
      } else if (f.opcode === 4) {
        s.snapped()
      }
    }
  })
  await opened
  let next = 1
  return {
    close: () => mux.close?.(),
    closed: () => closed,
    terminal: async () => {
      const { terminal } = await rpc('terminal.create', { worktree })
      const id = next++
      const s = {
        unacked: 0,
        timer: null,
        frames: {},
        reasons: [],
        errors: [],
        bytes: 0,
        image: ''
      }
      const snapped = new Promise((r) => (s.snapped = r))
      streams.set(id, s)
      send(
        9,
        0,
        C.encodeTerminalStreamJson({
          terminal: terminal.handle,
          streamId: id,
          client: { id: 'bench', type: 'desktop' },
          viewport: { cols: 120, rows: 40 },
          capabilities: { ackOutput: 1 }
        })
      )
      await Promise.race([snapped, sleep(5000)])
      await sleep(WINDOWS ? 4000 : 500)
      s.ask = () => send(11, id, C.encodeTerminalStreamJson({}))
      s.type = (t) => send(7, id, C.encodeTerminalStreamText(t))
      s.until = (needle, ms = 180_000) =>
        new Promise((ok, no) => {
          let tail = ''
          const timer = setTimeout(() => {
            s.on = s.on === mine ? null : s.on
            no(new Error(`no ${needle}; tail ${JSON.stringify(tail.slice(-300))}`))
          }, ms)
          const mine = (p) => {
            tail = (tail + Buffer.from(p).toString('latin1')).slice(-600 - p.length)
            if (tail.includes(needle)) {
              clearTimeout(timer)
              s.on = null
              ok(performance.now())
            }
          }
          s.on = mine
        })
      s.run = (script, ...args) => s.type(`node ${join(LAB, script)} ${args.join(' ')}\r`)
      return s
    }
  }
}

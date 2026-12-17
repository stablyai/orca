import { describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket, { WebSocketServer } from 'ws'
import { RexWire } from './rex-wire'
import {
  rexDataReceiveBudget,
  rexControlReceiveBudget,
  rexDataWireBudget,
  rexControlWireBudget,
  REX_DATA_MESSAGE_BYTES,
  REX_CONTROL_MESSAGE_BYTES
} from './rex-memory-budget'

describe.skipIf(process.platform === 'win32')('aggregate Rex wire memory', () => {
  it('does not resume a rejected oversized WebSocket message', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rex-wire-limit-'))
    const path = join(dir, 's')
    const server = createServer()
    const wss = new WebSocketServer({ server, perMessageDeflate: false })
    let wire: RexWire | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(path, resolve)
      })
      wire = new RexWire(path, '/api/control', 'rex.control.v1')
      await wire.ready()
      const peer = [...wss.clients][0]
      const rejected = expect(wire.next()).rejects.toThrow('Max payload size exceeded')
      peer.send(Buffer.alloc(1024 * 1024 + 1))
      await rejected
      expect(wire.canResume).toBe(false)
    } finally {
      wire?.close()
      for (const peer of wss.clients) {
        peer.terminate()
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
    await vi.waitFor(() => {
      expect(rexControlWireBudget.usage()).toEqual({ bytes: 0, objects: 0 })
      expect(rexControlReceiveBudget.usage()).toEqual({ bytes: 0, objects: 0 })
    })
  })

  it('accounts for incomplete data messages and rejects a message over the revision limit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rex-wire-fragments-'))
    const path = join(dir, 's')
    const server = createServer()
    const wss = new WebSocketServer({ server })
    let wire: RexWire | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(path, resolve)
      })
      wire = new RexWire(path, '/api/data', 'rex.data.terminal.v1')
      await wire.ready()
      const peer = [...wss.clients][0]
      await new Promise<void>((resolve, reject) =>
        peer.send(Buffer.alloc(REX_DATA_MESSAGE_BYTES - 1), { fin: false }, (error) =>
          error ? reject(error) : resolve()
        )
      )
      expect(rexDataWireBudget.usage()).toEqual({ bytes: REX_DATA_MESSAGE_BYTES, objects: 1 })
      expect(rexDataReceiveBudget.usage()).toEqual({ bytes: 0, objects: 0 })
      const next = wire.next()
      await expect(wire.next()).rejects.toThrow('single reader')
      peer.send(Buffer.from([42]), { fin: true })
      expect((await next).length).toBe(REX_DATA_MESSAGE_BYTES)
      expect(rexDataReceiveBudget.usage().bytes).toBe(REX_DATA_MESSAGE_BYTES + 128)
      const failed = expect(wire.next()).rejects.toThrow('Max payload size exceeded')
      peer.send(Buffer.alloc(REX_DATA_MESSAGE_BYTES + 1))
      await failed
      expect(wire.canResume).toBe(false)
    } finally {
      wire?.close()
      for (const peer of wss.clients) {
        peer.terminate()
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
    await vi.waitFor(() => expect(rexDataWireBudget.usage()).toEqual({ bytes: 0, objects: 0 }))
    expect(rexDataReceiveBudget.usage()).toEqual({ bytes: 0, objects: 0 })
  })

  it.each(['EPIPE', 'ECONNRESET', 'ERR_WS_PROTOCOL'] as const)(
    'classifies send callback failure: %s',
    async (code) => {
      const dir = await mkdtemp(join(tmpdir(), 'rex-wire-send-'))
      const path = join(dir, 's')
      const server = createServer()
      const wss = new WebSocketServer({ server })
      let wire: RexWire | undefined
      const spy = vi.spyOn(WebSocket.prototype, 'send')
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(path, resolve)
        })
        wire = new RexWire(path, '/api/control', 'rex.control.v1')
        await wire.ready()
        spy.mockImplementation((_data, options, cb) => {
          const callback = typeof options === 'function' ? options : cb
          callback?.(Object.assign(new Error('synthetic send failure'), { code }))
        })
        const checked = expect(wire.next()).rejects.toThrow('synthetic send failure')
        wire.send('fixture')
        await checked
        expect(wire.canResume).toBe(code !== 'ERR_WS_PROTOCOL')
        wire.close()
        expect(wire.canResume).toBe(false)
      } finally {
        spy.mockRestore()
        wire?.close()
        for (const peer of wss.clients) {
          peer.terminate()
        }
        await new Promise<void>((resolve) => wss.close(() => resolve()))
        await new Promise<void>((resolve) => server.close(() => resolve()))
        await rm(dir, { recursive: true, force: true })
      }
      await vi.waitFor(() => expect(rexControlWireBudget.usage()).toEqual({ bytes: 0, objects: 0 }))
    }
  )

  it('bounds simultaneous stalled streams, protects control traffic and releases credits', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rex-budget-'))
    const path = join(dir, 's')
    const server = createServer()
    const wss = new WebSocketServer({ server, perMessageDeflate: false })
    const peers: WebSocket[] = []
    const wires: RexWire[] = []
    wss.on('connection', (socket) => peers.push(socket))
    const frame = Buffer.alloc(REX_DATA_MESSAGE_BYTES, 0x41)
    const charge = frame.length + 128
    const reserved = 64 * 1024 * 1024 - charge * 7
    const pressure = rexDataReceiveBudget.reserve(reserved)!
    async function open(route: string) {
      const wire = new RexWire(
        path,
        route,
        route === '/api/data' ? 'rex.data.terminal.v1' : 'rex.control.v1'
      )
      wires.push(wire)
      await wire.ready()
      return { wire, peer: peers.at(-1)! }
    }
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(path, resolve)
      })
      for (let i = 0; i < 7; i++) {
        const { peer } = await open('/api/data')
        peer.send(frame)
        await vi.waitFor(
          () => expect(rexDataReceiveBudget.usage().bytes).toBe(reserved + charge * (i + 1)),
          {
            timeout: 5000
          }
        )
      }
      expect(rexDataWireBudget.usage()).toEqual({ bytes: 7 * REX_DATA_MESSAGE_BYTES, objects: 7 })
      // The frame held by a slow parser is still charged, not just the queue.
      expect((await wires[0].next()).length).toBe(frame.length)
      expect(rexDataReceiveBudget.usage().bytes).toBe(reserved + charge * 7)
      const overload = await open('/api/data')
      const rejected = expect(overload.wire.next()).rejects.toThrow(
        'aggregate receive budget exhausted'
      )
      overload.peer.send(frame)
      await rejected
      expect(rexDataReceiveBudget.usage().bytes).toBe(reserved + charge * 7)
      const control = await open('/api/control')
      expect(rexControlWireBudget.usage()).toEqual({ bytes: REX_CONTROL_MESSAGE_BYTES, objects: 1 })
      control.peer.send('control stays available')
      expect((await control.wire.next()).toString()).toBe('control stays available')
      expect(rexControlReceiveBudget.usage().objects).toBe(1)
      wires[0].close()
      expect(rexDataReceiveBudget.usage().bytes).toBe(reserved + charge * 6)
      const replacement = await open('/api/data')
      replacement.peer.send(frame)
      expect((await replacement.wire.next()).length).toBe(frame.length)
      expect(rexDataReceiveBudget.usage().bytes).toBe(reserved + charge * 7)
    } finally {
      pressure()
      for (const wire of wires) {
        wire.close()
      }
      for (const peer of peers) {
        peer.terminate()
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
    await vi.waitFor(() => {
      for (const budget of [
        rexDataReceiveBudget,
        rexControlReceiveBudget,
        rexDataWireBudget,
        rexControlWireBudget
      ]) {
        expect(budget.usage()).toEqual({ bytes: 0, objects: 0 })
      }
    })
  })
})

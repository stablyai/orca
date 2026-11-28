import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, chmod, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { RexPtyProvider } from './rex-pty-provider'
import { RexSessionStore } from './rex-session-store'
import { rexControlWireBudget } from './rex-memory-budget'
import type { RexSessionRecord } from './rex-session-record'

class TestProvider extends RexPtyProvider {
  capacity() {
    return this.reclaimCapacity()
  }
}
function make(store: RexSessionStore, endpoint = '/unused/socket') {
  return new TestProvider(endpoint, store, async () => {
    throw new Error('unexpected decode')
  })
}
function record(): RexSessionRecord {
  return {
    version: 1,
    backend: 'rex-local',
    id: `rex-${randomUUID()}`,
    incarnationId: randomUUID(),
    sessionId: `session:${randomUUID()}`,
    blockId: `block:${randomUUID()}`,
    rootPid: 123,
    cwd: '/tmp',
    server: { host_id: 'test', instance_id: 'test' }
  }
}
describe('Rex caller deadlines', () => {
  it('bounds an inventory stalled before connect and never returns partial absence', async () => {
    const store = new RexSessionStore('/unused/store')
    const gate = Promise.withResolvers<RexSessionRecord[]>()
    const list = vi.spyOn(store, 'list').mockReturnValue(gate.promise)
    vi.spyOn(store, 'pendingFreshIds').mockResolvedValue([])
    const provider = make(store)
    await expect(provider.listProcesses({ deadlineMs: Date.now() - 1 })).rejects.toThrow(
      'deadline elapsed'
    )
    expect(list).not.toHaveBeenCalled()
    const calls = Array.from({ length: 8 }, () =>
      provider.listProcesses({ deadlineMs: Date.now() + 50 })
    )
    const outcomes = Promise.allSettled(calls)
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(8))
    await expect(provider.listProcesses()).rejects.toThrow('inventory busy')
    expect((await outcomes).every((result) => result.status === 'rejected')).toBe(true)
    await expect(provider.listProcesses()).rejects.toThrow('inventory busy')
    gate.resolve([])
    await vi.waitFor(async () => expect(await provider.listProcesses()).toEqual([]))
  })
  it('coalesces a stalled capacity scan and does not continue after the deadline', async () => {
    vi.useFakeTimers()
    const store = new RexSessionStore('/unused/store')
    const gate = Promise.withResolvers<boolean>()
    const capacity = vi.spyOn(store, 'atCapacity').mockReturnValue(gate.promise)
    const list = vi.spyOn(store, 'list').mockResolvedValue([])
    const provider = make(store)
    try {
      const outcomes = Promise.allSettled([provider.capacity(), provider.capacity()])
      await vi.advanceTimersByTimeAsync(8001)
      expect((await outcomes).every((result) => result.status === 'rejected')).toBe(true)
      expect(capacity).toHaveBeenCalledTimes(1)
      gate.resolve(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(list).not.toHaveBeenCalled()
    } finally {
      gate.resolve(false)
      vi.useRealTimers()
    }
  })
  it.skipIf(process.platform === 'win32')(
    'aborts a real stalled Unix WebSocket welcome and releases connection capacity',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'rex-inventory-deadline-'))
      const socket = join(dir, 's')
      const server = createServer()
      const wss = new WebSocketServer({ server })
      const arrived = Promise.withResolvers<void>()
      wss.on('connection', (peer) => peer.once('message', () => arrived.resolve()))
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(socket, resolve)
        })
        await chmod(socket, 0o600)
        const store = new RexSessionStore(dir)
        const r = record()
        await store.save(r)
        const provider = make(store, socket)
        const request = expect(
          provider.listProcesses({ ptyIds: [r.id], deadlineMs: Date.now() + 500 })
        ).rejects.toThrow('deadline elapsed')
        await arrived.promise
        await request
        await vi.waitFor(() =>
          expect(rexControlWireBudget.usage()).toEqual({ bytes: 0, objects: 0 })
        )
      } finally {
        for (const peer of wss.clients) {
          peer.terminate()
        }
        await new Promise<void>((resolve) => wss.close(() => resolve()))
        await new Promise<void>((resolve) => server.close(() => resolve()))
        await rm(dir, { recursive: true, force: true })
      }
    }
  )
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../codex-app-server-connection-types'
import { CODEX_SHARED_SERVER_HUNG_MS } from './codex-shared-server-hang-watch'
import { CodexSharedLeaseQueue } from './codex-shared-lease-queue'
import type { CodexSharedServer } from './codex-shared-server'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { chat, launch, startThread } from './codex-shared-server-pool-fixture'

const openOpts = (sessionId: string) => ({
  sessionId,
  skillRoots: [] as const,
  codexVersion: '0.172.0'
})

function createRecoveryHarness(options: { relay?: boolean } = {}) {
  const servers: {
    pid: number
    handlers: CodexAppServerConnectionHandlers
    closeCalls: number
  }[] = []
  let nextThread = 1

  const pool = new CodexSharedServerPool(async (_launch, handlers = {}) => {
    let closed = false
    let closeResult: CodexAppServerConnection['closeResult'] = null
    const server = { pid: 8000 + servers.length, handlers, closeCalls: 0 }
    servers.push(server)
    return {
      pid: server.pid,
      get closed() {
        return closed
      },
      get closeResult() {
        return closeResult
      },
      ...(options.relay
        ? {
            relay: {
              reattached: false,
              ownServer: false,
              releaseOutput: () => {},
              endedWork: () => undefined,
              openWork: () => undefined
            }
          }
        : {}),
      request: async (method, params, reqOpts) => {
        if (params?.hang === true) {
          return new Promise(() => {})
        }
        let result: unknown = {}
        if (method === 'thread/start') {
          result = { thread: { id: `thread-${nextThread++}` } }
        }
        reqOpts?.onReply?.(result)
        return result
      },
      notify: () => {},
      respond: () => {},
      respondWithError: () => {},
      close: async () => {
        if (closed) {
          return true
        }
        server.closeCalls += 1
        closed = true
        closeResult = { root: 'exited', tree: 'exited' }
        handlers.onClose?.(new Error('retired'))
        handlers.onExit?.(new Error('retired'), { expected: true })
        return true
      }
    }
  })

  ;(pool as unknown as { ceiling: { lastSampleAt: number } }).ceiling.lastSampleAt =
    Number.POSITIVE_INFINITY

  const getServer = (): CodexSharedServer =>
    [
      ...(pool as unknown as { servers: Map<string, CodexSharedServer[]> }).servers.values()
    ].flat()[0]!

  return { pool, servers, getServer }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('CodexSharedServer safe retirement & queue drain wakeups', () => {
  it('quarantines a lease and retires the server once sibling protected workload and paused queue drain', async () => {
    const h = createRecoveryHarness()
    const a = await h.pool.open(launch(), chat().handlers, openOpts('rec-a'))
    const b = (await h.pool.open(
      launch(),
      chat().handlers,
      openOpts('rec-b')
    )) as CodexSharedServerLease
    const threadB = await startThread(b)
    const fake = h.servers[0]!

    let protectedWork = true
    b.sharedRecovery?.setProtectedWorkload(() => protectedWork)
    b.pauseReading()
    fake.handlers.onNotification?.('item/agentMessage/delta', {
      threadId: threadB,
      delta: 'buffered'
    })

    a.sharedRecovery?.quarantine(() => true)
    expect(fake.closeCalls).toBe(0)

    // Clearing protected workload still waits for b's queued frame to drain.
    protectedWork = false
    b.sharedRecovery?.noteStateChanged()
    expect(fake.closeCalls).toBe(0)

    // Resuming b drains its queue and triggers onDrained -> retires server once.
    b.resumeReading()
    expect(fake.closeCalls).toBe(1)
  })

  it('preserves hung METADATA_READS request identity through host.relay.metadataReads wrapper', async () => {
    vi.useFakeTimers()
    const h = createRecoveryHarness({ relay: true })
    const lease = (await h.pool.open(
      launch(),
      chat().handlers,
      openOpts('meta-hung')
    )) as CodexSharedServerLease
    const fake = h.servers[0]!

    const readPromise = lease
      .request('thread/read', { threadId: 't-meta', hang: true }, { timeoutMs: null })
      .catch(() => {})

    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS)
    await readPromise
    expect(fake.closeCalls).toBe(1)
  })

  it('wakes CodexSharedLeaseQueue onDrained once and cancels stale setImmediate on drop/take', async () => {
    let drainedCount = 0
    let dispatched = 0
    const queue = new CodexSharedLeaseQueue({
      canDispatch: () => true,
      dispatch: () => {
        dispatched += 1
      },
      backlog: () => {},
      refuse: () => {},
      onDrained: () => {
        drainedCount += 1
      }
    })

    // Push enough data to exceed the 64 KiB chunk budget so drain() schedules a setImmediate.
    const big = 'x'.repeat(40 * 1024)
    queue.push({ kind: 'notification', method: 'item/agentMessage/delta', params: { delta: big } })
    queue.push({ kind: 'notification', method: 'item/agentMessage/delta', params: { delta: big } })
    queue.push({ kind: 'notification', method: 'item/agentMessage/delta', params: { delta: big } })

    queue.drain()
    expect(dispatched).toBe(2)
    expect(drainedCount).toBe(0)

    // Dropping cancels the scheduled continuation; onDrained must not fire for dropped frames.
    queue.drop()
    await new Promise((resolve) => setImmediate(resolve))
    expect(drainedCount).toBe(0)

    // A normal single-chunk drain fires onDrained exactly once.
    queue.push({ kind: 'notification', method: 'item/agentMessage/delta', params: { delta: 'ok' } })
    queue.drain()
    expect(drainedCount).toBe(1)
  })

  it('adds zero idle polling timers on open or per-send', async () => {
    vi.useFakeTimers()
    const h = createRecoveryHarness()
    const lease = await h.pool.open(launch(), chat().handlers, openOpts('no-timers'))
    await startThread(lease)

    // After open and a completed thread/start, zero timers remain scheduled on the event loop.
    expect(vi.getTimerCount()).toBe(0)
  })
})

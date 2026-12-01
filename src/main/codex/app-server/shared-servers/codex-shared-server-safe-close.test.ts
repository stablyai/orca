import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../codex-app-server-connection-types'
import { CODEX_SHARED_SERVER_HUNG_MS } from './codex-shared-server-hang-watch'
import type { CodexSharedServer } from './codex-shared-server'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { chat, launch, startThread } from './codex-shared-server-pool-fixture'

type HangHarnessServer = {
  pid: number
  handlers: CodexAppServerConnectionHandlers
  closeCalls: number
  reattached: boolean
  requests: { method: string; params?: Record<string, unknown> }[]
  refused: (number | string)[]
  releaseHung: (index?: number) => void
}

const openOpts = (sessionId: string) => ({
  sessionId,
  skillRoots: [] as const,
  codexVersion: '0.172.0'
})

function createHangHarness(options: { reattached?: boolean } = {}) {
  const servers: HangHarnessServer[] = []
  let nextThread = 1

  const pool = new CodexSharedServerPool(async (_launch, handlers = {}) => {
    let closed = false
    let closeResult: CodexAppServerConnection['closeResult'] = null
    const hungResolvers: (() => void)[] = []
    const server: HangHarnessServer = {
      pid: 7000 + servers.length,
      handlers,
      closeCalls: 0,
      reattached: options.reattached ?? false,
      requests: [],
      refused: [],
      releaseHung: (index = 0) => hungResolvers[index]?.()
    }
    servers.push(server)

    return {
      pid: server.pid,
      get closed() {
        return closed
      },
      get closeResult() {
        return closeResult
      },
      ...(server.reattached
        ? {
            relay: {
              reattached: true,
              ownServer: false,
              releaseOutput: () => {},
              endedWork: () => undefined,
              openWork: () => undefined
            }
          }
        : {}),
      request: async (method, params, reqOpts) => {
        server.requests.push({ method, ...(params ? { params } : {}) })
        if (params?.hang === true) {
          return new Promise((resolve) => {
            hungResolvers.push(() => {
              const id =
                typeof params.threadId === 'string' ? params.threadId : `thread-${nextThread++}`
              const result = { thread: { id } }
              reqOpts?.onReply?.(result)
              resolve(result)
            })
          })
        }
        let result: unknown = {}
        if (method === 'thread/start' || method === 'thread/fork') {
          const id = `thread-${nextThread++}`
          result = { thread: { id } }
        } else if (method === 'thread/resume') {
          result = { thread: { id: params?.threadId ?? `thread-${nextThread++}` } }
        }
        reqOpts?.onReply?.(result)
        return result
      },
      notify: () => {},
      respond: () => {},
      respondWithError: (id) => {
        server.refused.push(id)
      },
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

describe('CodexSharedServer wire-order request settlement (zero tombstones)', () => {
  for (const count of [100, 1_000]) {
    it(`settles N=${count} paused (request, serverRequest/resolved) frames to 0 pending entries with 0 tombstones`, async () => {
      const h = createHangHarness()
      const lease = (await h.pool.open(
        launch(),
        chat().handlers,
        openOpts(`paused-${count}`)
      )) as CodexSharedServerLease
      const threadId = await startThread(lease)
      const server = h.getServer()
      const fake = h.servers[0]!

      lease.pauseReading()
      for (let i = 1; i <= count; i += 1) {
        fake.handlers.onServerRequest?.({
          id: i,
          method: 'item/commandExecution/requestApproval',
          params: { threadId }
        })
        fake.handlers.onNotification?.('serverRequest/resolved', { threadId, requestId: i })
      }

      // Wire-order resolution cleared every request before drain even started.
      expect(lease.recovery.pendingServerRequests.size).toBe(0)
      expect(
        (server.retirement as unknown as { pendingRequestOwners: Map<string, unknown> })
          .pendingRequestOwners.size
      ).toBe(0)

      lease.resumeReading()
      await new Promise((resolve) => setImmediate(resolve))
      await new Promise((resolve) => setImmediate(resolve))

      expect(lease.queue.pending).toBe(0)
      expect(lease.recovery.pendingServerRequests.size).toBe(0)
      expect(
        (server.retirement as unknown as { pendingRequestOwners: Map<string, unknown> })
          .pendingRequestOwners.size
      ).toBe(0)
    })
  }

  it('clears unrouted (request, serverRequest/resolved) pairs buffered before claim() to 0 pending entries', async () => {
    const h = createHangHarness()
    const lease = (await h.pool.open(
      launch(),
      chat().handlers,
      openOpts('unrouted-pair')
    )) as CodexSharedServerLease
    const server = h.getServer()
    const fake = h.servers[0]!

    // Buffer an unrouted request and its resolution before the thread is claimed.
    const threadId = 'thread-early'
    fake.handlers.onServerRequest?.({
      id: 'req-early-1',
      method: 'item/commandExecution/requestApproval',
      params: { threadId }
    })
    fake.handlers.onNotification?.('serverRequest/resolved', {
      threadId,
      requestId: 'req-early-1'
    })

    lease.claim(threadId, true)
    expect(lease.recovery.pendingServerRequests.size).toBe(0)
    expect(
      (server.retirement as unknown as { pendingRequestOwners: Map<string, unknown> })
        .pendingRequestOwners.size
    ).toBe(0)
  })

  it('clears pending tracking to 0 when shed() or closing refusal drops queued requests', async () => {
    const h = createHangHarness()
    const lease = (await h.pool.open(
      launch(),
      chat().handlers,
      openOpts('shed-refusal')
    )) as CodexSharedServerLease
    const threadId = await startThread(lease)
    const server = h.getServer()
    const fake = h.servers[0]!

    lease.pauseReading()
    fake.handlers.onServerRequest?.({
      id: 42,
      method: 'item/commandExecution/requestApproval',
      params: { threadId }
    })
    expect(lease.recovery.pendingServerRequests.size).toBe(1)

    lease.shed()
    expect(fake.refused).toContain(42)
    expect(lease.recovery.pendingServerRequests.size).toBe(0)
    expect(
      (server.retirement as unknown as { pendingRequestOwners: Map<string, unknown> })
        .pendingRequestOwners.size
    ).toBe(0)
  })
})

describe('CodexSharedServer single & concurrent multi-lease hung opens', () => {
  for (const method of ['thread/start', 'thread/resume', 'thread/fork'] as const) {
    it(`closes once at 120s when ${method} hangs with an idle sibling`, async () => {
      vi.useFakeTimers()
      const h = createHangHarness()
      const actor = await h.pool.open(launch(), chat().handlers, openOpts(`hung-${method}-a`))
      await h.pool.open(launch(), chat().handlers, openOpts(`hung-${method}-b`))
      const fake = h.servers[0]!

      const openPromise = actor
        .request(
          method,
          method === 'thread/resume' ? { threadId: 't-resume', hang: true } : { hang: true },
          { timeoutMs: null }
        )
        .catch(() => {})

      await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS - 1)
      expect(fake.closeCalls).toBe(0)

      await vi.advanceTimersByTimeAsync(1)
      await openPromise
      expect(fake.closeCalls).toBe(1)
    })
  }

  it('closes once without deadlock when 2+ leases hang concurrently on thread/start and thread/resume with an idle sibling', async () => {
    vi.useFakeTimers()
    const h = createHangHarness()
    const leaseA = await h.pool.open(launch(), chat().handlers, openOpts('multi-a'))
    const leaseB = await h.pool.open(launch(), chat().handlers, openOpts('multi-b'))
    await h.pool.open(launch(), chat().handlers, openOpts('multi-idle'))
    const fake = h.servers[0]!

    const reqA = leaseA.request('thread/start', { hang: true }, { timeoutMs: null }).catch(() => {})
    await vi.advanceTimersByTimeAsync(10_000)
    const reqB = leaseB
      .request('thread/resume', { threadId: 't-concurrent', hang: true }, { timeoutMs: null })
      .catch(() => {})

    // At 120s for leaseA: leaseB still has a non-hung pendingOpen -> must wait, not close yet.
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS - 10_000)
    expect(fake.closeCalls).toBe(0)

    // At 120s for leaseB: both leases are hung actors and leaseC is idle -> closes once.
    await vi.advanceTimersByTimeAsync(10_000)
    await Promise.all([reqA, reqB])
    expect(fake.closeCalls).toBe(1)
  })

  it('blocks close when the SAME hung actor lease has an extra non-hung pendingOpen or non-hung outstanding RPC', async () => {
    vi.useFakeTimers()
    const h = createHangHarness()
    const actor = await h.pool.open(launch(), chat().handlers, openOpts('same-actor-a'))
    await h.pool.open(launch(), chat().handlers, openOpts('same-actor-b'))
    const fake = h.servers[0]!

    const hungOpen = actor
      .request('thread/start', { hang: true }, { timeoutMs: null })
      .catch(() => {})
    await vi.advanceTimersByTimeAsync(30_000)
    // Extra non-hung outstanding RPC on the same lease.
    const extraRpc = actor
      .request('model/list', { hang: true }, { timeoutMs: null })
      .catch(() => {})

    // At 120s for hungOpen, extraRpc is only 90s old (non-hung) -> must block close.
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS - 30_000)
    expect(fake.closeCalls).toBe(0)

    // Once extraRpc also hits 120s, both requests on actor are hung -> closes once.
    await vi.advanceTimersByTimeAsync(30_000)
    await Promise.all([hungOpen, extraRpc])
    expect(fake.closeCalls).toBe(1)
  })

  it('blocks close when a sibling has a running turn, live tool item, pending server request, queued frame, or reattached relay', async () => {
    vi.useFakeTimers()
    const h = createHangHarness()
    const actor = await h.pool.open(launch(), chat().handlers, openOpts('sib-block-a'))
    const sibling = (await h.pool.open(
      launch(),
      chat().handlers,
      openOpts('sib-block-b')
    )) as CodexSharedServerLease
    const sibThread = await startThread(sibling)
    const fake = h.servers[0]!

    // Start a live tool item and a running turn on sibling.
    fake.handlers.onNotification?.('turn/started', {
      threadId: sibThread,
      turn: { id: 'turn-sib-1' }
    })
    fake.handlers.onNotification?.('item/started', {
      threadId: sibThread,
      turnId: 'turn-sib-1',
      item: { id: 'cmd-1', type: 'commandExecution' }
    })

    const hung = actor.request('thread/start', { hang: true }, { timeoutMs: null }).catch(() => {})
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS)
    expect(fake.closeCalls).toBe(0)

    // Complete turn and tool item -> now sibling is idle, server retires cleanly.
    fake.handlers.onNotification?.('item/completed', {
      threadId: sibThread,
      turnId: 'turn-sib-1',
      item: { id: 'cmd-1', type: 'commandExecution' }
    })
    fake.handlers.onNotification?.('turn/completed', {
      threadId: sibThread,
      turn: { id: 'turn-sib-1', status: 'completed' }
    })
    await hung
    expect(fake.closeCalls).toBe(1)
  })

  it('blocks close when physicalConnection.relay.reattached is true', async () => {
    vi.useFakeTimers()
    const h = createHangHarness({ reattached: true })
    const actor = await h.pool.open(launch(), chat().handlers, openOpts('reattached-a'))
    const fake = h.servers[0]!

    void actor.request('thread/start', { hang: true }, { timeoutMs: null }).catch(() => {})
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS)
    expect(fake.closeCalls).toBe(0)
  })
})

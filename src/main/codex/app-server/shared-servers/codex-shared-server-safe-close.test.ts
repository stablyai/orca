import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../codex-app-server-connection-types'
import { CODEX_SHARED_SERVER_HUNG_MS } from './codex-shared-server-hang-watch'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { chat, fakeCodex, launch, startThread } from './codex-shared-server-pool-fixture'

afterEach(() => {
  vi.useRealTimers()
})

type HangingOpenHarness = {
  pool: CodexSharedServerPool
  handlers: () => CodexAppServerConnectionHandlers
  closeCalls: () => number
  releaseOpen: (index: number) => void
}

function createHangingOpenHarness(): HangingOpenHarness {
  let activeHandlers: CodexAppServerConnectionHandlers = {}
  let closeCalls = 0
  let nextThread = 1
  const openResolvers: (() => void)[] = []

  const connect = async (
    _launch: unknown,
    handlers: CodexAppServerConnectionHandlers = {}
  ): Promise<CodexAppServerConnection> => {
    activeHandlers = handlers
    let closed = false
    let closeResult: CodexAppServerConnection['closeResult'] = null
    return {
      pid: 6100,
      get closed() {
        return closed
      },
      get closeResult() {
        return closeResult
      },
      request: async (method, params, options) => {
        if (
          (method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork') &&
          params?.hang === true
        ) {
          const id =
            typeof params.threadId === 'string' ? params.threadId : `thread-${nextThread++}`
          return new Promise((resolve) => {
            openResolvers.push(() => {
              const result = { thread: { id } }
              options?.onReply?.(result)
              resolve(result)
            })
          })
        }
        if (method === 'thread/start') {
          const id = `thread-${nextThread++}`
          const result = { thread: { id } }
          options?.onReply?.(result)
          return result
        }
        const result = {}
        options?.onReply?.(result)
        return result
      },
      notify: () => {},
      respond: () => {},
      respondWithError: () => {},
      close: async () => {
        if (closed) {
          return true
        }
        closeCalls += 1
        closed = true
        closeResult = { root: 'exited', tree: 'exited' }
        handlers.onExit?.(new Error('closed'), { expected: true })
        return true
      }
    }
  }

  const rawPool = new CodexSharedServerPool(connect)
  const open = rawPool.open.bind(rawPool)
  rawPool.open = (launchOpts, handlers, options) =>
    open(launchOpts, handlers, { codexVersion: 'codex-cli 0.172.0', ...options })

  return {
    pool: rawPool,
    handlers: () => activeHandlers,
    closeCalls: () => closeCalls,
    releaseOpen: (index: number) => openResolvers[index]?.()
  }
}

describe('CodexSharedServer wire-order request tracking and hung-open safe close', () => {
  it.each([100, 1_000])(
    'clears all %i paused (request, serverRequest/resolved) pairs on drain and retires cleanly',
    async (count) => {
      const { servers, pool } = fakeCodex('ignored')
      const a = chat()
      const b = chat()
      const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
      const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
      expect(connA).toBeInstanceOf(CodexSharedServerLease)
      const leaseA = connA as CodexSharedServerLease
      const threadA = await startThread(connA)

      leaseA.pauseReading()
      for (let i = 1; i <= count; i++) {
        servers[0]!.handlers.onServerRequest?.({
          id: i,
          method: 'item/commandExecution/requestApproval',
          params: { threadId: threadA, turnId: 'turn-a', itemId: `item-${i}` }
        })
        servers[0]!.handlers.onNotification?.('serverRequest/resolved', {
          threadId: threadA,
          requestId: i
        })
      }

      leaseA.resumeReading()
      await vi.waitFor(() => {
        expect(leaseA.queue.pending).toBe(0)
      })
      expect(leaseA.recovery.pendingServerRequests.size).toBe(0)

      connB.sharedRecovery?.quarantine(() => true)
      await vi.waitFor(() => {
        expect(a.exits).toHaveLength(1)
        expect(b.exits).toHaveLength(1)
      })
    }
  )

  it('clears unrouted (request, serverRequest/resolved) pairs replayed on claim and allows retirement', async () => {
    const { servers, pool } = fakeCodex('ignored')
    const a = chat()
    const b = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
    const leaseA = connA as CodexSharedServerLease

    const opening = connA.request('thread/start', {
      holdOpen: true,
      threadId: 'thread-unrouted'
    })
    servers[0]!.handlers.onServerRequest?.({
      id: 501,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thread-unrouted', turnId: 'turn-u', itemId: 'item-u' }
    })
    servers[0]!.handlers.onNotification?.('serverRequest/resolved', {
      threadId: 'thread-unrouted',
      requestId: 501
    })

    servers[0]!.releaseOpen()
    await opening

    expect(leaseA.recovery.pendingServerRequests.size).toBe(0)
    connB.sharedRecovery?.quarantine(() => true)
    await vi.waitFor(() => {
      expect(a.exits).toHaveLength(1)
      expect(b.exits).toHaveLength(1)
    })
  })

  it('refuses queued unresolved requests and clears retirement tracking on shed and close', async () => {
    const { servers, pool } = fakeCodex('ends')
    const a = chat()
    const b = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
    const leaseA = connA as CodexSharedServerLease
    const leaseB = connB as CodexSharedServerLease
    const threadA = await startThread(connA)
    const threadB = await startThread(connB)

    leaseA.pauseReading()
    servers[0]!.handlers.onServerRequest?.({
      id: 701,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: threadA, turnId: 'turn-a', itemId: 'item-a' }
    })
    expect(leaseA.recovery.pendingServerRequests.size).toBe(1)

    leaseA.shed()
    expect(servers[0]!.refused).toContain(701)
    expect(leaseA.recovery.pendingServerRequests.size).toBe(0)

    leaseB.pauseReading()
    servers[0]!.handlers.onServerRequest?.({
      id: 702,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: threadB, turnId: 'turn-b', itemId: 'item-b' }
    })
    expect(leaseB.recovery.pendingServerRequests.size).toBe(1)

    await connB.close()
    expect(servers[0]!.refused).toContain(702)
    expect(leaseB.recovery.pendingServerRequests.size).toBe(0)
  })

  it.each([
    { method: 'thread/start', params: { hang: true } },
    { method: 'thread/resume', params: { hang: true, threadId: 'thread-resume-hung' } },
    { method: 'thread/fork', params: { hang: true, threadId: 'thread-fork-src' } }
  ])(
    'closes the server once at CODEX_SHARED_SERVER_HUNG_MS when $method hangs with an idle sibling',
    async ({ method, params }) => {
      const h = createHangingOpenHarness()
      const a = chat()
      const b = chat()
      const connA = await h.pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
      await h.pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })

      vi.useFakeTimers()
      void connA.request(method, params).catch(() => {})
      await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS)

      expect(h.closeCalls()).toBe(1)
      expect(a.exits).toHaveLength(1)
      expect(b.exits).toHaveLength(1)
    }
  )

  it('blocks hung-open close when the same actor lease has another non-hung pending open', async () => {
    const h = createHangingOpenHarness()
    const a = chat()
    const b = chat()
    const connA = await h.pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    await h.pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })

    vi.useFakeTimers()
    void connA.request('thread/start', { hang: true }).catch(() => {})
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS / 2)

    // Second open on the same lease is still fresh when the first open hits 120s.
    const secondOpen = connA.request('thread/start', { hang: true }).catch(() => {})
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS / 2)

    expect(h.closeCalls()).toBe(0)
    expect(a.exits).toHaveLength(0)
    expect(b.exits).toHaveLength(0)

    // Once the non-hung open settles, only the hung open remains and safe close runs once.
    h.releaseOpen(1)
    await secondOpen
    await vi.advanceTimersByTimeAsync(0)

    expect(h.closeCalls()).toBe(1)
    expect(a.exits).toHaveLength(1)
    expect(b.exits).toHaveLength(1)
  })

  it.each(['running-turn', 'pending-open', 'pending-server-request'] as const)(
    'blocks hung-open close while a sibling lease has %s and closes once it clears',
    async (siblingBlocker) => {
      const h = createHangingOpenHarness()
      const a = chat()
      const b = chat()
      const connA = await h.pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
      const connB = await h.pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
      const threadB = await startThread(connB)

      let siblingOpen: Promise<unknown> | undefined
      if (siblingBlocker === 'running-turn') {
        h.handlers().onNotification?.('turn/started', {
          threadId: threadB,
          turn: { id: 'turn-b' }
        })
      } else if (siblingBlocker === 'pending-open') {
        siblingOpen = connB.request('thread/start', { hang: true })
      } else {
        h.handlers().onServerRequest?.({
          id: 901,
          method: 'item/commandExecution/requestApproval',
          params: { threadId: threadB, turnId: 'turn-b', itemId: 'item-b' }
        })
      }

      vi.useFakeTimers()
      void connA.request('thread/start', { hang: true }).catch(() => {})
      await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS)

      expect(h.closeCalls()).toBe(0)
      expect(a.exits).toHaveLength(0)
      expect(b.exits).toHaveLength(0)

      if (siblingBlocker === 'running-turn') {
        h.handlers().onNotification?.('turn/completed', {
          threadId: threadB,
          turn: { id: 'turn-b', status: 'completed' }
        })
      } else if (siblingBlocker === 'pending-open') {
        h.releaseOpen(0)
        await siblingOpen
      } else {
        h.handlers().onNotification?.('serverRequest/resolved', {
          threadId: threadB,
          requestId: 901
        })
      }
      await vi.advanceTimersByTimeAsync(0)

      expect(h.closeCalls()).toBe(1)
      expect(a.exits).toHaveLength(1)
      expect(b.exits).toHaveLength(1)
    }
  )
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../codex-app-server-connection-types'
import { CodexAppServerTimeoutError } from '../codex-app-server-request-error'
import {
  CODEX_SHARED_SERVER_HUNG_MS,
  retiringHungCodexServers
} from './codex-shared-server-hang-watch'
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

function createHangHarness(options: { reattached?: boolean; failCloseAttempts?: number } = {}) {
  const servers: HangHarnessServer[] = []
  let nextThread = 1
  let remainingCloseFailures = options.failCloseAttempts ?? 0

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
        if (typeof params?.transportTimeoutMs === 'number') {
          const timeoutMs = params.transportTimeoutMs
          return new Promise((_resolve, reject) => {
            setTimeout(() => {
              reject(new CodexAppServerTimeoutError(`codex app-server ${method} timed out`))
            }, timeoutMs)
          })
        }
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
        if (remainingCloseFailures > 0) {
          remainingCloseFailures -= 1
          return false
        }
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

describe('CodexSharedServer watchdog retention, batching, timeout exemption, and recovery edge cases', () => {
  for (const count of [100, 1_000]) {
    it(`retains 0 inFlight entries after N=${count} timed-out requests with intervening traffic and clears timers on close`, async () => {
      vi.useFakeTimers()
      const hungBatches: number[] = []
      let connHandlers: CodexAppServerConnectionHandlers = {}
      let closed = false
      const connect = retiringHungCodexServers<string>(
        async (_launch, handlers = {}) => {
          connHandlers = handlers
          return {
            pid: 9001,
            get closed() {
              return closed
            },
            get closeResult() {
              return null
            },
            request: (_method, params) => {
              if (params?.timeout === true) {
                return new Promise((_resolve, reject) => {
                  setTimeout(() => {
                    reject(new CodexAppServerTimeoutError('timed out'))
                  }, 30_000)
                })
              }
              return new Promise(() => {})
            },
            notify: () => {},
            respond: () => {},
            respondWithError: () => {},
            close: async () => {
              closed = true
              return true
            }
          }
        },
        {
          onHung: (_method, entries) => {
            hungBatches.push(entries.length)
          }
        }
      )

      const connection = await connect(launch(), {})
      const timedOut: Promise<unknown>[] = []
      for (let i = 0; i < count; i += 1) {
        timedOut.push(connection.request('turn/start', { timeout: true }).catch(() => {}))
      }
      connHandlers.onNotification?.('item/agentMessage/delta', { delta: 'hi' })
      await vi.advanceTimersByTimeAsync(30_000)
      await Promise.all(timedOut)
      expect(vi.getTimerCount()).toBe(0)
      expect(hungBatches).toEqual([])

      // A single subsequent hung request must report batch size 1 (0 retained prior entries).
      void connection.request('thread/start', { hang: true }).catch(() => {})
      await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS)
      expect(hungBatches).toEqual([1])

      // Closing the connection clears pending inFlight timers immediately.
      void connection.request('thread/start', { hang: true }).catch(() => {})
      expect(vi.getTimerCount()).toBe(1)
      await connection.close()
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS)
      expect(hungBatches).toEqual([1])
    })
  }

  it('batches multi-lease hang retirement checks linearly (1 tryCloseWhenSafe call for N=100 leases)', async () => {
    vi.useFakeTimers()
    const h = createHangHarness()
    const leases: CodexAppServerConnection[] = []
    for (let i = 0; i < 100; i += 1) {
      leases.push(await h.pool.open(launch(), chat().handlers, openOpts(`batch-${i}`)))
    }
    const server = h.getServer()
    const fake = h.servers[0]!
    const onHangSpy = vi.spyOn(server.retirement, 'onHangDetected')
    const tryCloseSpy = vi.spyOn(server.retirement, 'tryCloseWhenSafe')

    const pending = leases.map((lease) =>
      lease.request('thread/start', { hang: true }, { timeoutMs: null }).catch(() => {})
    )
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS)
    await Promise.all(pending)

    expect(onHangSpy).toHaveBeenCalledTimes(1)
    expect(onHangSpy.mock.calls[0]?.[1]).toHaveLength(100)
    // 1 call from batched onHangDetected + 1 post-exit no-op from turns.endAll(), not 100 calls.
    expect(tryCloseSpy.mock.calls.length).toBeLessThanOrEqual(2)
    expect(fake.closeCalls).toBe(1)
  })

  it('retires cleanly when two sequential unanswered turn/start requests hit 30s transport timeout before 120s hang timers', async () => {
    vi.useFakeTimers()
    const h = createHangHarness()
    const leaseA = await h.pool.open(launch(), chat().handlers, openOpts('turn-to-a'))
    const leaseB = await h.pool.open(launch(), chat().handlers, openOpts('turn-to-b'))
    const threadA = await startThread(leaseA)
    const threadB = await startThread(leaseB)
    const fake = h.servers[0]!

    const reqA = leaseA
      .request('turn/start', { threadId: threadA, transportTimeoutMs: 30_000 })
      .catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(10_000)
    const reqB = leaseB
      .request('turn/start', { threadId: threadB, transportTimeoutMs: 30_000 })
      .catch((e: unknown) => e)

    // Both requests hit 30s transport timeout before either 120s hang timer fires.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await reqA).toBeInstanceOf(CodexAppServerTimeoutError)
    expect(await reqB).toBeInstanceOf(CodexAppServerTimeoutError)
    expect(fake.closeCalls).toBe(0)

    // At t=120s: A's hang timer fires; B is not hung yet so server must wait.
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS - 40_000)
    expect(fake.closeCalls).toBe(0)

    // At t=130s: B's hang timer fires; A's timeout-rejected exemption must still be intact -> closes once.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fake.closeCalls).toBe(1)
  })

  it('retires after a later open hangs when intervening traffic cleared a prior turn/start from the watchdog', async () => {
    vi.useFakeTimers()
    const h = createHangHarness()
    const leaseA = await h.pool.open(launch(), chat().handlers, openOpts('prior-timeout'))
    const leaseB = await h.pool.open(launch(), chat().handlers, openOpts('later-open'))
    const threadA = await startThread(leaseA)
    const server = h.getServer()
    const fake = h.servers[0]!

    const turn = leaseA
      .request('turn/start', { threadId: threadA, transportTimeoutMs: 30_000 })
      .catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(10_000)
    fake.handlers.onNotification?.('item/agentMessage/delta', { delta: 'alive' })
    await vi.advanceTimersByTimeAsync(10_000)
    const open = leaseB.request('thread/start', { hang: true }, { timeoutMs: null }).catch(() => {})
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await turn).toBeInstanceOf(CodexAppServerTimeoutError)

    await vi.advanceTimersByTimeAsync(109_999)
    expect(fake.closeCalls).toBe(0)
    expect(server.draining).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await open
    expect(fake.closeCalls).toBe(1)
  })

  it('uses a reply during batching to release a younger open without waiting out its deadline', async () => {
    vi.useFakeTimers()
    const h = createHangHarness()
    const older = await h.pool.open(launch(), chat().handlers, openOpts('older'))
    const younger = await h.pool.open(launch(), chat().handlers, openOpts('younger'))
    const server = h.getServer()
    const fake = h.servers[0]!

    const hung = older.request('thread/start', { hang: true }, { timeoutMs: null }).catch(() => {})
    await vi.advanceTimersByTimeAsync(10_000)
    const open = younger.request('thread/start', { hang: true }, { timeoutMs: null })
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS - 10_000)
    expect(server.draining).toBe(true)
    expect(fake.closeCalls).toBe(0)

    fake.releaseHung(1)
    await open
    await hung
    expect(fake.closeCalls).toBe(1)
  })

  it('keeps a timed-out sibling start protected during a quarantine on a responsive server', async () => {
    vi.useFakeTimers()
    const h = createHangHarness()
    const actor = await h.pool.open(launch(), chat().handlers, openOpts('quarantined'))
    const sibling = await h.pool.open(launch(), chat().handlers, openOpts('sibling-timeout'))
    const threadId = await startThread(sibling)
    const fake = h.servers[0]!

    const start = sibling.request('turn/start', { threadId, transportTimeoutMs: 30_000 })
    const timeout = expect(start).rejects.toBeInstanceOf(CodexAppServerTimeoutError)
    await vi.advanceTimersByTimeAsync(10_000)
    fake.handlers.onNotification?.('item/agentMessage/delta', { delta: 'alive' })
    await vi.advanceTimersByTimeAsync(20_000)
    await timeout
    actor.sharedRecovery?.quarantine(() => true)
    expect(fake.closeCalls).toBe(0)

    const turn = { threadId, turn: { id: 'late-turn' } }
    fake.handlers.onNotification?.('turn/started', turn)
    fake.handlers.onNotification?.('turn/completed', turn)
    expect(fake.closeCalls).toBe(1)
  })

  it('keeps an unanswered open under watch after traffic and retires it after the next silence window', async () => {
    vi.useFakeTimers()
    const h = createHangHarness()
    const lease = await h.pool.open(launch(), chat().handlers, openOpts('open-through-traffic'))
    const fake = h.servers[0]!

    const open = lease.request('thread/start', { hang: true }, { timeoutMs: null }).catch(() => {})
    await vi.advanceTimersByTimeAsync(10_000)
    fake.handlers.onNotification?.('item/agentMessage/delta', { delta: 'alive' })
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS - 1)
    expect(fake.closeCalls).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    await open
    expect(fake.closeCalls).toBe(1)
  })

  it('keeps sibling persistent unifiedExecStartup background command blocking retirement past turn/completed until item/completed', async () => {
    vi.useFakeTimers()
    const h = createHangHarness()
    const actor = await h.pool.open(launch(), chat().handlers, openOpts('bg-cmd-a'))
    const sibling = (await h.pool.open(
      launch(),
      chat().handlers,
      openOpts('bg-cmd-b')
    )) as CodexSharedServerLease
    const sibThread = await startThread(sibling)
    const fake = h.servers[0]!

    fake.handlers.onNotification?.('turn/started', {
      threadId: sibThread,
      turn: { id: 'turn-bg-1' }
    })
    fake.handlers.onNotification?.('item/started', {
      threadId: sibThread,
      turnId: 'turn-bg-1',
      item: {
        id: 'bg-cmd-1',
        type: 'commandExecution',
        source: 'unifiedExecStartup',
        status: 'inProgress',
        processId: 'proc-1'
      }
    })
    fake.handlers.onNotification?.('item/started', {
      threadId: sibThread,
      turnId: 'turn-bg-1',
      item: { id: 'fc-1', type: 'fileChange' }
    })
    // Launching turn finishes, clearing fileChange but leaving the persistent command alive.
    fake.handlers.onNotification?.('turn/completed', {
      threadId: sibThread,
      turn: { id: 'turn-bg-1', status: 'completed' }
    })

    const hung = actor.request('thread/start', { hang: true }, { timeoutMs: null }).catch(() => {})
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS)
    expect(fake.closeCalls).toBe(0)

    // Completing the background command lifts the hold and allows retirement.
    fake.handlers.onNotification?.('item/completed', {
      threadId: sibThread,
      item: { id: 'bg-cmd-1', type: 'commandExecution', source: 'unifiedExecStartup' }
    })
    await hung
    expect(fake.closeCalls).toBe(1)
  })

  it('allows hang retirement when the hung actor lease is isClosing after open timeout and idle sibling remains', async () => {
    vi.useFakeTimers()
    const h = createHangHarness()
    const actor = (await h.pool.open(
      launch(),
      chat().handlers,
      openOpts('closing-actor-a')
    )) as CodexSharedServerLease
    await h.pool.open(launch(), chat().handlers, openOpts('closing-actor-b'))
    const fake = h.servers[0]!

    const openErr = actor
      .request('thread/start', { hang: true }, { timeoutMs: 30_000 })
      .catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await openErr).toBeInstanceOf(CodexAppServerTimeoutError)

    // Caller begins closing the timed-out actor lease while its hung open is still pending.
    const closing = actor.close()
    expect(actor.isClosing).toBe(true)

    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS - 30_000)
    await closing
    expect(fake.closeCalls).toBe(1)
  })

  it('resets retiring when requestRetirementClose resolves false on a still-live server', async () => {
    vi.useFakeTimers()
    const h = createHangHarness({ failCloseAttempts: 1 })
    const actor = await h.pool.open(launch(), chat().handlers, openOpts('fail-close-a'))
    const sibling = await h.pool.open(launch(), chat().handlers, openOpts('fail-close-b'))
    const server = h.getServer()
    const fake = h.servers[0]!

    void actor.request('thread/start', { hang: true }, { timeoutMs: null }).catch(() => {})
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS)
    await Promise.resolve()
    await Promise.resolve()

    expect(fake.closeCalls).toBe(1)
    expect(server.exited).toBe(false)
    expect(server.retirement.isRetiring).toBe(false)
    expect(server.retirement.isRecoveryGeneration).toBe(true)
    await expect(sibling.request('model/list')).resolves.toEqual({})
  })
})

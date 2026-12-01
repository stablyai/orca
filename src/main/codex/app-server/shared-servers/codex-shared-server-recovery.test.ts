import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { CodexAppServerTimeoutError } from '../codex-app-server-session'
import { claudeChildCloseProven } from '../../../claude/child-process/claude-child-exit-proof-ladder'
import { RetryableProcessExitProof } from '@orca/process-host/retryable-process-exit-proof'
import { CODEX_SHARED_SERVER_HUNG_MS } from './codex-shared-server-hang-watch'
import {
  CodexSharedServerPool,
  MAX_CODEX_SHARED_SERVER_GENERATIONS
} from './codex-shared-server-pool'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import { CodexSharedServerRetirement } from './codex-shared-server-safe-close'
import { CodexSharedServerTurns } from './codex-shared-server-turns'
import type { CodexSharedLeaseHost } from './codex-shared-lease-host'
import { chat, fakeCodex, launch, startThread } from './codex-shared-server-pool-fixture'

afterEach(() => {
  vi.useRealTimers()
})

describe('CodexSharedServer safe-close predicate, hang watch, and generation cap', () => {
  it('quarantines and waits for every sibling safety term before closing, with zero polling timers', async () => {
    const { servers, pool } = fakeCodex('ignored')
    const a = chat()
    const b = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
    const threadA = await startThread(connA)
    const threadB = await startThread(connB)

    // Sibling B has an active silent turn (no frames, e.g. silent reasoning) + open tool + approval.
    servers[0]!.handlers.onNotification?.('turn/started', {
      threadId: threadB,
      turn: { id: 'turn-b' }
    })
    servers[0]!.handlers.onNotification?.('item/started', {
      threadId: threadB,
      item: { id: 'tool-b', type: 'commandExecution', status: 'inProgress' }
    })
    servers[0]!.handlers.onServerRequest?.({
      id: 99,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: threadB, turnId: 'turn-b', itemId: 'tool-b' }
    })
    let bProtected = true
    connB.sharedRecovery?.setProtectedWorkload(() => bProtected)

    // Lease A quarantines the shared server after an unconfirmed silent turn.
    connA.sharedRecovery?.quarantine(() => true)
    expect(a.exits).toEqual([])
    expect(b.exits).toEqual([])

    // New chat C must NOT join the draining/quarantined server: it gets a replacement server.
    const c = chat()
    await pool.open(launch(), c.handlers, { sessionId: 'c', skillRoots: [] })
    expect(servers).toHaveLength(2)

    // Clearing only some sibling terms still keeps the server alive.
    servers[0]!.handlers.onNotification?.('serverRequest/resolved', {
      threadId: threadB,
      requestId: 99
    })
    expect(b.exits).toEqual([])

    servers[0]!.handlers.onNotification?.('item/completed', {
      threadId: threadB,
      item: { id: 'tool-b', type: 'commandExecution', status: 'completed' }
    })
    expect(b.exits).toEqual([])

    servers[0]!.handlers.onNotification?.('turn/completed', {
      threadId: threadB,
      turn: { id: 'turn-b', status: 'completed' }
    })
    expect(b.exits).toEqual([])

    // Clearing the last protected workload term synchronously closes the quarantined server.
    bProtected = false
    connB.sharedRecovery?.noteStateChanged()
    await vi.waitFor(() => {
      expect(a.exits).toHaveLength(1)
      expect(b.exits).toHaveLength(1)
    })
    expect(threadA).toBeTruthy()
  })

  it('protects a sibling with pending open, unanswered start, or outstanding RPC from hang-watch retirement', async () => {
    const { servers, pool } = fakeCodex('ignored')
    const a = chat()
    const b = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
    const threadA = await startThread(connA)
    const threadB = await startThread(connB)

    // Sibling B has a pending approval (zero frames across the whole server!).
    servers[0]!.handlers.onServerRequest?.({
      id: 77,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: threadB, turnId: 'turn-b', itemId: 'cmd-b' }
    })

    vi.useFakeTimers()
    void connA.request('turn/start', { threadId: threadA, timesOut: true }).catch(() => {})
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS)

    // Zero server frames is NOT proof that sibling B's silent approval is safe to kill.
    expect(a.exits).toEqual([])
    expect(b.exits).toEqual([])

    // Draining prevents a new chat from joining the hung server.
    await pool.open(launch(), chat().handlers, { sessionId: 'c', skillRoots: [] })
    expect(servers).toHaveLength(2)

    // Once sibling B's approval resolves, the hang retirement closes server 0 safely.
    servers[0]!.handlers.onNotification?.('serverRequest/resolved', {
      threadId: threadB,
      requestId: 77
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(a.exits).toHaveLength(1)
    expect(b.exits).toHaveLength(1)
  })

  it('protects pending thread opens and outstanding RPCs on sibling leases', async () => {
    const { servers, pool } = fakeCodex('ignored')
    const a = chat()
    const b = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })

    const openingB = connB.request('thread/start', { holdOpen: true })
    connA.sharedRecovery?.quarantine(() => true)
    expect(a.exits).toEqual([])
    expect(b.exits).toEqual([])

    servers[0]!.releaseOpen()
    await openingB
    await vi.waitFor(() => {
      expect(a.exits).toHaveLength(1)
      expect(b.exits).toHaveLength(1)
    })
  })

  it('clears orphaned live items on turn/completed and closes when two leases quarantine simultaneously', async () => {
    const { servers, pool } = fakeCodex('ignored')
    const a = chat()
    const b = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
    const threadA = await startThread(connA)
    const threadB = await startThread(connB)

    // Sibling B starts an item whose item/completed is never sent, then turn/completed arrives.
    servers[0]!.handlers.onNotification?.('turn/started', {
      threadId: threadB,
      turn: { id: 'turn-b' }
    })
    servers[0]!.handlers.onNotification?.('item/started', {
      threadId: threadB,
      turnId: 'turn-b',
      item: { id: 'orphan-tool', type: 'mcpToolCall', status: 'inProgress' }
    })
    servers[0]!.handlers.onNotification?.('turn/completed', {
      threadId: threadB,
      turn: { id: 'turn-b', status: 'interrupted' }
    })

    // Both A and B quarantine simultaneously, with A temporarily blocked by an open prompt.
    servers[0]!.handlers.onServerRequest?.({
      id: 55,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: threadA, turnId: 'turn-a', itemId: 'cmd-a' }
    })
    connA.sharedRecovery?.quarantine(() => true)
    connB.sharedRecovery?.quarantine(() => true)
    expect(a.exits).toEqual([])
    expect(b.exits).toEqual([])

    // Resolving A's prompt lets both mutually-quarantined leases close the server cleanly.
    servers[0]!.handlers.onNotification?.('serverRequest/resolved', {
      threadId: threadA,
      requestId: 55
    })
    await vi.waitFor(() => {
      expect(a.exits).toHaveLength(1)
      expect(b.exits).toHaveLength(1)
    })
  })

  it('caps generations per launch key at 2 across draining, stopping, and unproven trees, with cancellable waits', async () => {
    expect(MAX_CODEX_SHARED_SERVER_GENERATIONS).toBe(2)
    let spawns = 0
    const exits: ((tree: 'exited' | 'unverifiable') => void)[] = []
    const pool = new CodexSharedServerPool(async (_launch, handlers = {}) => {
      spawns += 1
      let closed = false
      let closeResult: CodexAppServerConnection['closeResult'] = null
      const connection: CodexAppServerConnection = {
        pid: 9000 + spawns,
        get closed() {
          return closed
        },
        get closeResult() {
          return closeResult
        },
        request: async (method) => (method === 'initialize' ? {} : {}),
        notify: () => {},
        respond: () => {},
        respondWithError: () => {},
        close: async () => closeResult?.tree === 'exited'
      }
      const exitNow = (tree: 'exited' | 'unverifiable') => {
        closeResult = { root: 'exited', tree }
        if (!closed) {
          closed = true
          handlers.onClose?.(new Error('exited'))
          handlers.onExit?.(new Error('exited'), { expected: true })
        }
      }
      exits.push(exitNow)
      return connection
    })

    // Generation 1 opens and is quarantined (draining, kept alive by sibling b1).
    const opts = (sessionId: string, signal?: AbortSignal) => ({
      sessionId,
      skillRoots: [] as const,
      codexVersion: '0.172.0',
      ...(signal ? { signal } : {})
    })
    const a1 = await pool.open(launch(), chat().handlers, opts('a1'))
    const b1 = await pool.open(launch(), chat().handlers, opts('b1'))
    b1.sharedRecovery?.setProtectedWorkload(() => true)
    a1.sharedRecovery?.quarantine(() => true)
    expect(spawns).toBe(1)

    // Generation 2 opens for chat c2, then also quarantines (kept alive by sibling d2).
    const c2 = await pool.open(launch(), chat().handlers, opts('c2'))
    const d2 = await pool.open(launch(), chat().handlers, opts('d2'))
    d2.sharedRecovery?.setProtectedWorkload(() => true)
    c2.sharedRecovery?.quarantine(() => true)
    expect(spawns).toBe(2)

    // Both credits for this launch key are occupied: a 3rd open waits (does NOT spawn a 3rd server).
    const abortThird = new AbortController()
    const abortedOpen = pool.open(launch(), chat().handlers, opts('e3-aborted', abortThird.signal))
    await Promise.resolve()
    expect(spawns).toBe(2)

    // Aborting the waiter rejects cleanly without spawning.
    abortThird.abort(new Error('cancelled while waiting'))
    await expect(abortedOpen).rejects.toThrow('cancelled while waiting')
    expect(spawns).toBe(2)

    // A different launch key is NOT blocked by the first launch key's cap.
    await pool.open(launch('/home/other/.codex'), chat().handlers, opts('other-key'))
    expect(spawns).toBe(3)

    // Another waiter on the original launch key waits until physical tree exit frees a credit.
    let fourthResolved = false
    const fourthOpen = pool.open(launch(), chat().handlers, opts('f4')).then((conn) => {
      fourthResolved = true
      return conn
    })
    await Promise.resolve()
    expect(fourthResolved).toBe(false)
    expect(spawns).toBe(3)

    // Unproven close (tree stays unverifiable even if root exited) does NOT release credit!
    b1.sharedRecovery?.setProtectedWorkload(() => false)
    b1.sharedRecovery?.noteStateChanged()
    exits[0]!('unverifiable')
    await Promise.resolve()
    await Promise.resolve()
    expect(fourthResolved).toBe(false)
    expect(spawns).toBe(3)

    // Proven physical tree exit of generation 2 releases its credit and wakes fourthOpen.
    exits[1]!('exited')
    await fourthOpen
    expect(fourthResolved).toBe(true)
    expect(spawns).toBe(4)
  })

  it('releases timed-out interrupt owners on lease close while keeping live sibling interrupts protected', async () => {
    let spawns = 0
    const pool = new CodexSharedServerPool(async (_launch, handlers = {}) => {
      spawns += 1
      let closed = false
      return {
        pid: 6100 + spawns,
        get closed() {
          return closed
        },
        get closeResult() {
          return closed ? { root: 'exited' as const, tree: 'exited' as const } : null
        },
        request: async (method, params) => {
          if (method === 'turn/interrupt' && params?.timesOut === true) {
            throw new CodexAppServerTimeoutError('codex app-server turn/interrupt exceeded 5ms')
          }
          if (method === 'thread/start') {
            return { thread: { id: 't-survivor' } }
          }
          return {}
        },
        notify: () => {},
        respond: () => {},
        respondWithError: () => {},
        close: async () => {
          closed = true
          handlers.onClose?.(new Error('closed'))
          handlers.onExit?.(new Error('closed'), { expected: true })
          return true
        }
      }
    })
    const opts = (sessionId: string) => ({
      sessionId,
      skillRoots: [] as const,
      codexVersion: '0.172.0'
    })
    const survivor = chat()
    const connSurvivor = await pool.open(launch(), survivor.handlers, opts('survivor'))
    const survivorThread = await startThread(connSurvivor)

    // Close 100 leases after unanswered turn/interrupt timeouts.
    for (let i = 0; i < 100; i += 1) {
      const conn = await pool.open(launch(), chat().handlers, opts(`closed-${i}`))
      await conn
        .request('turn/interrupt', {
          threadId: `t-closed-${i}`,
          turnId: `turn-closed-${i}`,
          timesOut: true
        })
        .catch(() => {})
      await conn.close()
    }
    const liveSibling = chat()
    const connLive = await pool.open(launch(), liveSibling.handlers, opts('live-sibling'))
    await connLive
      .request('turn/interrupt', {
        threadId: survivorThread,
        turnId: 'turn-live-timeout',
        timesOut: true
      })
      .catch(() => {})
    connSurvivor.sharedRecovery?.quarantine(() => true)
    expect(survivor.exits).toEqual([])
    expect(liveSibling.exits).toEqual([])
    // Closing the live sibling releases its timed-out interrupt owner and allows safe retirement.
    await connLive.close()
    await vi.waitFor(() => {
      expect(survivor.exits).toHaveLength(1)
    })
    expect(spawns).toBe(1)
  })

  it('scales quarantined safe-close rechecks linearly at N=100 and N=1,000 leases', async () => {
    const runAtScale = async (n: number): Promise<number> => {
      const { pool } = fakeCodex('ignored')
      let evaluations = 0
      const leases: CodexAppServerConnection[] = []
      for (let i = 0; i < n - 1; i += 1) {
        const conn = await pool.open(launch(), chat().handlers, {
          sessionId: `q-${n}-${i}`,
          skillRoots: []
        })
        leases.push(conn)
      }
      const protectedSibling = await pool.open(launch(), chat().handlers, {
        sessionId: `p-${n}`,
        skillRoots: []
      })
      protectedSibling.sharedRecovery?.setProtectedWorkload(() => true)
      for (const conn of leases) {
        conn.sharedRecovery?.quarantine(() => {
          evaluations += 1
          return true
        })
      }
      evaluations = 0
      protectedSibling.sharedRecovery?.noteStateChanged()
      return evaluations
    }
    const evals100 = await runAtScale(100)
    const evals1000 = await runAtScale(1_000)
    expect(evals100).toBeLessThanOrEqual(100)
    expect(evals1000).toBeLessThanOrEqual(1_000)
  })

  it('fences shared-server lease requests synchronously before yielding to close', async () => {
    let closeCalls = 0
    let resolveClose: (() => void) | null = null
    const requestsSent: string[] = []
    const pool = new CodexSharedServerPool(async (_launch, handlers = {}) => {
      let closed = false
      return {
        pid: 4242,
        get closed() {
          return closed
        },
        get closeResult() {
          return closed ? { root: 'exited' as const, tree: 'exited' as const } : null
        },
        request: async (method) => {
          requestsSent.push(method)
          return method === 'thread/start' ? { thread: { id: 't-1' } } : {}
        },
        notify: () => {},
        respond: () => {},
        respondWithError: () => {},
        close: async () => {
          closeCalls += 1
          await new Promise<void>((resolve) => {
            resolveClose = resolve
          })
          closed = true
          handlers.onClose?.(new Error('closed'))
          handlers.onExit?.(new Error('closed'), { expected: true })
          return true
        }
      }
    })
    const opts = (sessionId: string) => ({
      sessionId,
      skillRoots: [] as const,
      codexVersion: '0.172.0'
    })
    const connA = await pool.open(launch(), chat().handlers, opts('a'))
    const connB = await pool.open(launch(), chat().handlers, opts('b'))
    requestsSent.length = 0

    // Quarantine A with idle sibling B: retirement commits synchronously and fences B immediately.
    connA.sharedRecovery?.quarantine(() => true)
    expect(closeCalls).toBe(1)
    await expect(connB.request('turn/start', { threadId: 't-b' })).rejects.toThrow(/closed/)
    expect(requestsSent).toEqual([])
    resolveClose!()
  })

  it('keeps an unproven retired server with attached leases charged to the two-generation cap', async () => {
    let spawns = 0
    const pool = new CodexSharedServerPool(async () => {
      spawns += 1
      return {
        pid: 7000 + spawns,
        closed: false,
        closeResult: null,
        request: async () => ({}),
        notify: () => {},
        respond: () => {},
        respondWithError: () => {},
        // Close fails to prove exit while leases remain attached.
        close: async () => false
      }
    })
    const opts = (sessionId: string, signal?: AbortSignal) => ({
      sessionId,
      skillRoots: [] as const,
      codexVersion: '0.172.0',
      ...(signal ? { signal } : {})
    })
    const gen1 = await pool.open(launch(), chat().handlers, opts('g1'))
    gen1.sharedRecovery?.quarantine(() => true)
    await Promise.resolve()
    await Promise.resolve()
    expect(spawns).toBe(1)

    const gen2 = await pool.open(launch(), chat().handlers, opts('g2'))
    gen2.sharedRecovery?.quarantine(() => true)
    await Promise.resolve()
    await Promise.resolve()
    expect(spawns).toBe(2)

    // Both generations are unproven with attached leases; a 3rd open must NOT spawn a 3rd server.
    const ac = new AbortController()
    const third = pool.open(launch(), chat().handlers, opts('g3', ac.signal))
    await Promise.resolve()
    expect(spawns).toBe(2)
    ac.abort(new Error('blocked by unproven cap'))
    await expect(third).rejects.toThrow('blocked by unproven cap')
    expect(spawns).toBe(2)
  })

  it('retries root-exited servers with unverified trees on later opens and frees credit once proven', async () => {
    let spawns = 0
    let proveTree = false
    const exits: (() => void)[] = []
    const pool = new CodexSharedServerPool(async (_launch, handlers = {}) => {
      spawns += 1
      let closed = false
      let closeResult: CodexAppServerConnection['closeResult'] = null
      const conn: CodexAppServerConnection = {
        pid: 8100 + spawns,
        get closed() {
          return closed
        },
        get closeResult() {
          return closeResult
        },
        request: async () => ({}),
        notify: () => {},
        respond: () => {},
        respondWithError: () => {},
        close: async () => {
          closeResult = { root: 'exited', tree: proveTree ? 'exited' : 'unverifiable' }
          if (!closed) {
            closed = true
            handlers.onClose?.(new Error('exited'))
            handlers.onExit?.(new Error('exited'), { expected: true })
          }
          return true
        }
      }
      exits.push(() => {
        closeResult = { root: 'exited', tree: proveTree ? 'exited' : 'unverifiable' }
        if (!closed) {
          closed = true
          handlers.onClose?.(new Error('exited'))
          handlers.onExit?.(new Error('exited'), { expected: true })
        }
      })
      return conn
    })
    const opts = (sessionId: string) => ({
      sessionId,
      skillRoots: [] as const,
      codexVersion: '0.172.0'
    })
    const g1 = await pool.open(launch(), chat().handlers, opts('g1'))
    g1.sharedRecovery?.quarantine(() => true)
    await Promise.resolve()
    await Promise.resolve()
    const g2 = await pool.open(launch(), chat().handlers, opts('g2'))
    g2.sharedRecovery?.quarantine(() => true)
    await Promise.resolve()
    await Promise.resolve()
    expect(spawns).toBe(2)

    // Both exited with unverifiable trees; once tree proof becomes available, a new open retries and succeeds.
    proveTree = true
    const g3 = await pool.open(launch(), chat().handlers, opts('g3'))
    expect(g3).toBeTruthy()
    expect(spawns).toBe(3)
    expect(exits).toHaveLength(3)
  })

  it('does not kill a new healthy running turn on a delayed hang-watch owner', async () => {
    const { servers, pool } = fakeCodex('ignored')
    const a = chat()
    const b = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
    const threadA = await startThread(connA)
    const threadB = await startThread(connB)

    // Sibling B has a pending approval while A's account/read triggers hang detection.
    servers[0]!.handlers.onServerRequest?.({
      id: 404,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: threadB, turnId: 'turn-b', itemId: 'cmd-b' }
    })
    vi.useFakeTimers()
    void connA.request('turn/start', { threadId: threadA, timesOut: true }).catch(() => {})
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS)
    expect(a.exits).toEqual([])
    expect(b.exits).toEqual([])

    // Traffic resumes and A starts a new healthy turn before B's approval resolves.
    servers[0]!.handlers.onNotification?.('turn/started', {
      threadId: threadA,
      turn: { id: 'healthy-turn-a' }
    })
    servers[0]!.handlers.onNotification?.('serverRequest/resolved', {
      threadId: threadB,
      requestId: 404
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(a.exits).toEqual([])
    expect(b.exits).toEqual([])

    // Once A's healthy turn finishes, delayed retirement can safely close.
    servers[0]!.handlers.onNotification?.('turn/completed', {
      threadId: threadA,
      turn: { id: 'healthy-turn-a', status: 'completed' }
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(a.exits).toHaveLength(1)
    expect(b.exits).toHaveLength(1)
  })

  it('wakes quarantined safe-close immediately when a paused sibling drains its final queued frame', async () => {
    const { servers, pool } = fakeCodex('ignored')
    const a = chat()
    const b = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
    const threadB = await startThread(connB)

    connB.pauseReading?.()
    servers[0]!.handlers.onNotification?.('thread/status/changed', {
      threadId: threadB,
      status: { type: 'idle' }
    })
    connA.sharedRecovery?.quarantine(() => true)
    expect(a.exits).toEqual([])
    expect(b.exits).toEqual([])

    // Draining B's final queued idle frame must wake safe-close without any extra notification.
    connB.resumeReading?.()
    await vi.waitFor(() => {
      expect(a.exits).toHaveLength(1)
      expect(b.exits).toHaveLength(1)
    })
  })

  it('does not cache unverifiable descendant trees as settled under claudeChildCloseProven and retries reap to free credit', async () => {
    let reaps = 0
    let treeExited = false
    const proof = new RetryableProcessExitProof(claudeChildCloseProven)
    const runClose = () =>
      proof.run(async () => {
        reaps += 1
        return {
          root: 'exited' as const,
          tree: treeExited ? ('exited' as const) : ('unverifiable' as const)
        }
      })

    // First close observes root exit with unverifiable tree: must NOT be cached as settled.
    expect(await runClose()).toEqual({ root: 'exited', tree: 'unverifiable' })
    expect(reaps).toBe(1)

    // Once descendant proof becomes available, a retry re-runs reap and caches the proven exit.
    treeExited = true
    expect(await runClose()).toEqual({ root: 'exited', tree: 'exited' })
    expect(reaps).toBe(2)

    // Subsequent close reuses the cached proven result without extra reaps.
    expect(await runClose()).toEqual({ root: 'exited', tree: 'exited' })
    expect(reaps).toBe(2)
  })

  const makeDrainHost = (
    physical: CodexAppServerConnection,
    turns: CodexSharedServerTurns,
    retirement: Partial<CodexSharedServerRetirement>,
    onTurnsChanged: () => void
  ) =>
    ({
      pid: 1,
      closed: false,
      connection: physical,
      claim: () => {},
      backlog: () => {},
      refuse: () => {},
      answer: () => true,
      hasRunningTurn: (threads: Iterable<string>) =>
        [...threads].some((threadId) => turns.runningOn(threadId) !== undefined),
      turnsChanged: onTurnsChanged,
      retirement,
      releaseMayProve: async () => {},
      router: { heldByOther: () => false, unclaim: () => {}, openSettled: () => {} },
      abandon: async () => true,
      threadReleased: async () => {},
      trackTurnStart: () => {},
      noteTurnStarted: () => {},
      release: async () => ({ writerStopped: true, workloadGone: true }),
      workloadVerdict: () => 'exited' as const,
      afterReap: async () => {}
    }) as unknown as CodexSharedLeaseHost

  const enqueueChunkedPayload = (lease: CodexSharedServerLease, frameCount: number) => {
    const text = 'x'.repeat(10 * 1024)
    lease.pauseReading()
    for (let i = 0; i < frameCount; i += 1) {
      lease.deliver({
        kind: 'notification',
        method: 'item/agentMessage/delta',
        params: { threadId: 'thread-b', delta: text }
      })
    }
  }

  it('wakes retirement exactly once after a 210 KB+ async setImmediate queue drain with zero per-chunk scans', async () => {
    const createDrainHarness = () => {
      const leases = new Set<CodexSharedServerLease>()
      const turns = new CodexSharedServerTurns()
      let retirementCloses = 0
      let turnsChangedCalls = 0
      const physical = {
        closed: false,
        close: vi.fn(async () => true)
      } as unknown as CodexAppServerConnection
      const retirement = new CodexSharedServerRetirement({
        leases,
        turns,
        exited: false,
        physicalConnection: physical,
        draining: false,
        hasRunningTurn: (threads) =>
          [...threads].some((threadId) => turns.runningOn(threadId) !== undefined),
        requestRetirementClose: async () => {
          retirementCloses += 1
          return true
        }
      })
      turns.onChanged(() => {
        turnsChangedCalls += 1
        retirement.tryCloseWhenSafe()
      })
      const host = makeDrainHost(physical, turns, retirement, () => turns.changed())
      const leaseA = new CodexSharedServerLease(host, {}, 'a')
      const leaseB = new CodexSharedServerLease(host, {}, 'b')
      leases.add(leaseA)
      leases.add(leaseB)
      return {
        leaseA,
        leaseB,
        retirement,
        getCloses: () => retirementCloses,
        getWakes: () => turnsChangedCalls
      }
    }

    // 24 x 10 KB (~240 KB) spans 4 x 64 KB async chunks via setImmediate.
    const h = createDrainHarness()
    enqueueChunkedPayload(h.leaseB, 24)
    expect(h.leaseB.queue.bytes).toBeGreaterThan(210 * 1024)
    h.retirement.quarantineLease(h.leaseA, () => true)
    expect(h.getCloses()).toBe(0)

    h.leaseB.resumeReading()
    expect(h.leaseB.queue.pending).toBeGreaterThan(0)
    expect(h.getCloses()).toBe(0)
    expect(h.getWakes()).toBe(0)

    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(h.leaseB.queue.pending).toBeGreaterThan(0)
    expect(h.getCloses()).toBe(0)
    expect(h.getWakes()).toBe(0)

    await vi.waitFor(() => expect(h.leaseB.queue.pending).toBe(0))
    expect(h.getWakes()).toBe(1)
    expect(h.getCloses()).toBe(1)

    // N vs 10N drain bounds: 10 frames (~100 KB) vs 100 frames (~1 MB) each wake retirement once.
    const small = createDrainHarness()
    enqueueChunkedPayload(small.leaseB, 10)
    small.leaseB.resumeReading()
    await vi.waitFor(() => expect(small.leaseB.queue.pending).toBe(0))

    const large = createDrainHarness()
    enqueueChunkedPayload(large.leaseB, 100)
    large.leaseB.resumeReading()
    await vi.waitFor(() => expect(large.leaseB.queue.pending).toBe(0))

    expect(small.getWakes()).toBe(1)
    expect(large.getWakes()).toBe(1)
  })

  it('cancels pending async drain callbacks on drop, endQuietly, and finish', async () => {
    const runCancelCase = async (cancel: (lease: CodexSharedServerLease) => void) => {
      let wakes = 0
      let dispatched = 0
      const physical = { closed: false } as unknown as CodexAppServerConnection
      const host = makeDrainHost(
        physical,
        new CodexSharedServerTurns(),
        { clearLease: () => {} },
        () => {
          wakes += 1
        }
      )
      const lease = new CodexSharedServerLease(
        host,
        { onNotification: () => void (dispatched += 1) },
        'cancel-test'
      )
      enqueueChunkedPayload(lease, 24)
      lease.resumeReading()
      expect(lease.queue.pending).toBeGreaterThan(0)
      const dispatchedBeforeCancel = dispatched
      cancel(lease)
      for (let i = 0; i < 5; i += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      expect(wakes).toBe(0)
      expect(dispatched).toBe(dispatchedBeforeCancel)
    }

    await runCancelCase((lease) => lease.queue.drop())
    await runCancelCase((lease) => lease.endQuietly())
    await runCancelCase((lease) => lease.fail(new Error('server died'), false))
  })
})

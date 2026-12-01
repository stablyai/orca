import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { CODEX_SHARED_SERVER_HUNG_MS } from './codex-shared-server-hang-watch'
import {
  CodexSharedServerPool,
  MAX_CODEX_SHARED_SERVER_GENERATIONS
} from './codex-shared-server-pool'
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
    await Promise.resolve()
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

  it('caps generations per launch key at 2 across draining, stopping, and unproven trees, with cancellable waits', async () => {
    expect(MAX_CODEX_SHARED_SERVER_GENERATIONS).toBe(2)
    let spawns = 0
    const exits: (() => void)[] = []
    let closeReturnsProven = false
    const pool = new CodexSharedServerPool(async (_launch, handlers = {}) => {
      spawns += 1
      let closed = false
      const exitNow = () => {
        if (!closed) {
          closed = true
          handlers.onClose?.(new Error('exited'))
          handlers.onExit?.(new Error('exited'), { expected: true })
        }
      }
      exits.push(exitNow)
      const connection: CodexAppServerConnection = {
        pid: 9000 + spawns,
        get closed() {
          return closed
        },
        closeResult: null,
        request: async (method) => (method === 'initialize' ? {} : {}),
        notify: () => {},
        respond: () => {},
        respondWithError: () => {},
        close: async () => {
          if (closeReturnsProven) {
            exitNow()
            return true
          }
          // Unproven stop: server stays in stopping/unproven and keeps its generation credit!
          return false
        }
      }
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

    // Another waiter on the original launch key waits until physical exit frees a credit.
    let fourthResolved = false
    const fourthOpen = pool.open(launch(), chat().handlers, opts('f4')).then((conn) => {
      fourthResolved = true
      return conn
    })
    await Promise.resolve()
    expect(fourthResolved).toBe(false)
    expect(spawns).toBe(3)

    // Unproven close does NOT release credit!
    b1.sharedRecovery?.setProtectedWorkload(() => false)
    b1.sharedRecovery?.noteStateChanged()
    await Promise.resolve()
    expect(fourthResolved).toBe(false)
    expect(spawns).toBe(3)

    // Physical exit of generation 1 releases the credit and wakes fourthOpen.
    closeReturnsProven = true
    exits[0]!()
    await fourthOpen
    expect(fourthResolved).toBe(true)
    expect(spawns).toBe(4)
  })
})

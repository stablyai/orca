import { afterEach, describe, expect, it, vi } from 'vitest'
import { toCodexAppServerResponseError } from '../codex-app-server-request-error'
import { CODEX_SHARED_LEASE_MAX_QUEUED_FRAMES } from './codex-shared-server-lease'
import { chat, fakeCodex, launch, startThread } from './codex-shared-server-pool-fixture'
import { CodexSharedServerTurns } from './codex-shared-server-turns'
import { CodexSharedServerWindowsJob } from './codex-shared-server-windows-job'

afterEach(() => {
  vi.useRealTimers()
})

describe('shared Codex app-servers', () => {
  it('routes each thread to its own chat on one server and copies server-wide frames to all', async () => {
    const { servers, pool } = fakeCodex()
    const a = chat()
    const b = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
    expect(servers).toHaveLength(1)
    const threadA = await startThread(connA)
    const threadB = await startThread(connB)
    const { handlers } = servers[0]!
    handlers.onNotification?.('item/started', { threadId: threadA, item: { id: 'x' } })
    handlers.onNotification?.('item/started', { threadId: threadB, item: { id: 'y' } })
    handlers.onNotification?.('account/rateLimits/updated', { rateLimits: {} })

    expect(a.notifications.map((n) => n.method)).toEqual([
      'thread/started',
      'item/started',
      'account/rateLimits/updated'
    ])
    expect(a.notifications[1]?.params).toEqual({ threadId: 'thread-1', item: { id: 'x' } })
    expect(b.notifications[1]?.params).toEqual({ threadId: 'thread-2', item: { id: 'y' } })
    // One initialize for the server; the chats' own handshakes never reach Codex.
    await connA.request('initialize', {})
    expect(servers[0]!.requests.filter((r) => r.method === 'initialize')).toHaveLength(1)
  })

  it('closing a chat interrupts its running turn and unsubscribes its thread, leaving the server up', async () => {
    const { servers, pool } = fakeCodex()
    const a = chat()
    const b = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
    const threadA = await startThread(connA)
    servers[0]!.handlers.onNotification?.('turn/started', {
      threadId: threadA,
      turn: { id: 'turn-1' }
    })
    await expect(connA.close()).resolves.toBe(true)
    const teardown = servers[0]!.requests.filter((r) =>
      ['turn/interrupt', 'thread/unsubscribe'].includes(r.method)
    )
    expect(teardown).toEqual([
      { method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-1' } },
      { method: 'thread/unsubscribe', params: { threadId: 'thread-1' } }
    ])
    expect(a.exits).toEqual([{ message: 'codex app-server connection closed', expected: true }])
    expect(connB.closed).toBe(false)
  })

  it('keeps routing a closing chat until its turns are proven over, interrupting a helper it announces meanwhile', async () => {
    vi.useFakeTimers()
    const { servers, pool } = fakeCodex('later')
    const a = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    await pool.open(launch(), chat().handlers, { sessionId: 'b', skillRoots: [] })
    const threadA = await startThread(connA)
    const { handlers } = servers[0]!
    handlers.onNotification?.('turn/started', { threadId: threadA, turn: { id: 't' } })
    const closing = connA.close()
    await vi.advanceTimersByTimeAsync(0)
    handlers.onNotification?.('item/started', {
      threadId: threadA,
      item: { type: 'subAgentActivity', id: 'i1', kind: 'started', agentThreadId: 'helper-1' }
    })
    handlers.onNotification?.('turn/started', { threadId: 'helper-1', turn: { id: 'h' } })
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(closing).resolves.toBe(true)
    expect(a.notifications).toContainEqual({
      method: 'turn/started',
      params: { threadId: 'helper-1', turn: { id: 'h' } }
    })
    expect(servers[0]!.requests).toContainEqual({
      method: 'turn/interrupt',
      params: { threadId: 'helper-1', turnId: 'h' }
    })
  })

  it('never proves a Stop while a timed-out turn/start may still run, until that turn is seen', async () => {
    vi.useFakeTimers()
    const { servers, pool } = fakeCodex()
    const connA = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
    await pool.open(launch(), chat().handlers, { sessionId: 'b', skillRoots: [] })
    const threadA = await startThread(connA)
    const timedOut = connA
      .request('turn/start', { threadId: threadA, hang: true })
      .catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await timedOut).toBeInstanceOf(Error)
    const firstClose = connA.close()
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(firstClose).resolves.toBe(false)
    // Codex runs the late start after all; Stop interrupts it and then proves.
    servers[0]!.handlers.onNotification?.('turn/started', {
      threadId: threadA,
      turn: { id: 'late' }
    })
    const retry = connA.close()
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(retry).resolves.toBe(true)
    expect(servers[0]!.requests.some((r) => r.method === 'turn/interrupt')).toBe(true)
  })

  it('makes a recovering chat resume its thread only after the old lease has let go of it', async () => {
    vi.useFakeTimers()
    const { servers, pool } = fakeCodex('later')
    const a = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    const threadA = await startThread(connA)
    servers[0]!.handlers.onNotification?.('turn/started', { threadId: threadA, turn: { id: 't' } })
    connA.pauseReading?.()
    for (let i = 0; i <= CODEX_SHARED_LEASE_MAX_QUEUED_FRAMES; i += 1) {
      servers[0]!.handlers.onNotification?.('item/agentMessage/delta', { threadId: threadA })
    }
    // The chat hears its exit only once its turn is stopped.
    expect(a.exits).toEqual([])
    const replacement = await pool.open(launch(), chat().handlers, {
      sessionId: 'a',
      skillRoots: []
    })
    // The replacement's resume waits until the old chat's cleanup is done with the thread.
    const resumed = replacement.request('thread/resume', { threadId: threadA })
    await vi.advanceTimersByTimeAsync(5_000)
    await resumed
    expect(a.exits).toHaveLength(1)
    // The old chat let go of the thread before the replacement subscribed to it again.
    const order = servers[0]!.requests
      .filter((r) => r.params?.threadId === threadA)
      .map((r) => r.method)
      .filter((method) => method === 'thread/unsubscribe' || method === 'thread/resume')
    expect(order).toEqual(['thread/unsubscribe', 'thread/resume'])
  })

  it('does not interrupt the turn of a chat that reopened a thread another chat let go of', async () => {
    vi.useFakeTimers()
    const { servers, pool } = fakeCodex()
    const connA = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), chat().handlers, { sessionId: 'b', skillRoots: [] })
    const resuming = connA.request(
      'thread/resume',
      { threadId: 'shared-thread', holdOpen: true },
      { timeoutMs: 1_000 }
    )
    const failed = expect(resuming).rejects.toThrow('exceeded 1000ms')
    await vi.advanceTimersByTimeAsync(1_500)
    await failed
    servers[0]!.releaseOpen()
    await connB.request('thread/resume', { threadId: 'shared-thread' })
    servers[0]!.handlers.onNotification?.('turn/started', {
      threadId: 'shared-thread',
      turn: { id: 'b-turn' }
    })
    await connA.close()
    expect(servers[0]!.requests.filter((r) => r.method === 'turn/interrupt')).toEqual([])
  })

  describe('exact no-active-turn refusal recovery', () => {
    it('settles an orphaned turn immediately on exact refusal without touching sibling threads', async () => {
      vi.useFakeTimers()
      const { servers, pool } = fakeCodex('ignored', 'exited', true, {
        interruptError: (params) =>
          params?.threadId === 'thread-1' && params?.turnId === 'turn-orphaned'
            ? toCodexAppServerResponseError('turn/interrupt', {
                code: -32600,
                message: 'no active turn to interrupt'
              })
            : null
      })
      const connA = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
      const connB = await pool.open(launch(), chat().handlers, { sessionId: 'b', skillRoots: [] })
      const threadA = await startThread(connA)
      const threadB = await startThread(connB)
      servers[0]!.handlers.onNotification?.('turn/started', {
        threadId: threadA,
        turn: { id: 'turn-orphaned' }
      })
      servers[0]!.handlers.onNotification?.('turn/started', {
        threadId: threadB,
        turn: { id: 'turn-b' }
      })

      let settled: boolean | undefined
      const closing = connA.close().then((value) => {
        settled = value
        return value
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(true)
      await expect(closing).resolves.toBe(true)

      // Sibling thread B still has its active turn and was never interrupted.
      expect(
        servers[0]!.requests.filter(
          (r) => r.method === 'turn/interrupt' && r.params?.threadId === threadB
        )
      ).toEqual([])
      expect(connB.closed).toBe(false)
    })

    it('leaves an unopened turn on the retry path when writer-stop gets exact refusal before turn/started', async () => {
      vi.useFakeTimers()
      let attempts = 0
      const { servers, pool } = fakeCodex('ignored', 'exited', true, {
        interruptError: (params) => {
          if (params?.threadId !== 'thread-1' || params?.turnId !== 'turn-opening') {
            return null
          }
          attempts += 1
          if (attempts === 1) {
            return toCodexAppServerResponseError('turn/interrupt', {
              code: -32600,
              message: 'no active turn to interrupt'
            })
          }
          servers[0]!.handlers.onNotification?.('turn/completed', {
            threadId: 'thread-1',
            turn: { id: 'turn-opening', status: 'interrupted' }
          })
          return null
        }
      })
      const connA = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
      await pool.open(launch(), chat().handlers, { sessionId: 'b', skillRoots: [] })
      const threadA = await startThread(connA)
      await connA.request('turn/start', { threadId: threadA, replyTurnId: 'turn-opening' })

      let settled: boolean | undefined
      const closing = connA.close().then((value) => {
        settled = value
        return value
      })
      await vi.advanceTimersByTimeAsync(0)
      // Opening turn was refused before turn/started, so close must NOT treat it as completed.
      expect(settled).toBeUndefined()
      expect(attempts).toBe(1)

      // Real turn/started arrives after the refusal and must NOT be ignored via recentlyCompleted.
      servers[0]!.handlers.onNotification?.('turn/started', {
        threadId: threadA,
        turn: { id: 'turn-opening' }
      })
      await vi.advanceTimersByTimeAsync(15_000)
      await expect(closing).resolves.toBe(true)
      expect(attempts).toBe(2)
    })

    it('ignores lease turn/interrupt exact refusal for unopened turns but settles observed-started turns without clearing newer turns', async () => {
      vi.useFakeTimers()
      let notifyStartedDuringInterrupt = false
      let acceptCloseInterrupt = false
      const { servers, pool } = fakeCodex('ignored', 'exited', true, {
        interruptError: (params) => {
          if (notifyStartedDuringInterrupt && params?.turnId === 'turn-unopened') {
            notifyStartedDuringInterrupt = false
            servers[0]!.handlers.onNotification?.('turn/started', {
              threadId: String(params.threadId),
              turn: { id: 'turn-unopened' }
            })
          }
          if (acceptCloseInterrupt && params?.turnId === 'turn-unopened') {
            servers[0]!.handlers.onNotification?.('turn/completed', {
              threadId: String(params.threadId),
              turn: { id: 'turn-unopened', status: 'interrupted' }
            })
            return null
          }
          return toCodexAppServerResponseError('turn/interrupt', {
            code: -32600,
            message: 'no active turn to interrupt'
          })
        }
      })
      const connA = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
      const connB = await pool.open(launch(), chat().handlers, { sessionId: 'b', skillRoots: [] })
      const threadA = await startThread(connA)
      const threadB = await startThread(connB)
      await connA.request('turn/start', { threadId: threadA, replyTurnId: 'turn-unopened' })
      await connB.request('turn/start', { threadId: threadB, replyTurnId: 'turn-b' })
      servers[0]!.handlers.onNotification?.('turn/started', {
        threadId: threadB,
        turn: { id: 'turn-b' }
      })

      // Even if turn/started arrives while awaiting the refusal, the send started before turn/started.
      notifyStartedDuringInterrupt = true
      await expect(
        connA.request('turn/interrupt', { threadId: threadA, turnId: 'turn-unopened' })
      ).rejects.toThrow('no active turn to interrupt')

      // Subsequent close on A MUST still interrupt turn-unopened (not skipped as already completed).
      servers[0]!.requests.length = 0
      acceptCloseInterrupt = true
      await expect(connA.close()).resolves.toBe(true)
      expect(servers[0]!.requests.filter((r) => r.method === 'turn/interrupt')).toEqual([
        { method: 'turn/interrupt', params: { threadId: threadA, turnId: 'turn-unopened' } }
      ])

      // On B (where turn/started was observed after turn/start reply), a stale turn id refusal
      // does not clear turn-b, while an exact refusal for turn-b clears it immediately.
      await expect(
        connB.request('turn/interrupt', { threadId: threadB, turnId: 'turn-stale' })
      ).rejects.toThrow('no active turn to interrupt')
      await expect(
        connB.request('turn/interrupt', { threadId: threadB, turnId: 'turn-b' })
      ).rejects.toThrow('no active turn to interrupt')

      servers[0]!.requests.length = 0
      let settledB: boolean | undefined
      const closingB = connB.close().then((value) => {
        settledB = value
        return value
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(settledB).toBe(true)
      await expect(closingB).resolves.toBe(true)
      expect(servers[0]!.requests.filter((r) => r.method === 'turn/interrupt')).toEqual([])
    })

    it.each([
      ['no longer accepting interrupts', 'no longer accepting interrupts'],
      ['generic -32600 error', 'invalid request']
    ])('does not clear a running turn on %s', async (_label, message) => {
      vi.useFakeTimers()
      const { servers, pool } = fakeCodex('ignored', 'exited', true, {
        interruptError: () =>
          toCodexAppServerResponseError('turn/interrupt', { code: -32600, message })
      })
      const connA = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
      await pool.open(launch(), chat().handlers, { sessionId: 'b', skillRoots: [] })
      const threadA = await startThread(connA)
      servers[0]!.handlers.onNotification?.('turn/started', {
        threadId: threadA,
        turn: { id: 'turn-1' }
      })

      await expect(
        connA.request('turn/interrupt', { threadId: threadA, turnId: 'turn-1' })
      ).rejects.toThrow(message)

      let settled: boolean | undefined
      const closing = connA.close().then((value) => {
        settled = value
        return value
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBeUndefined()
      await vi.advanceTimersByTimeAsync(40_000)
      await expect(closing).resolves.toBe(false)
    })

    it('turn/started for an already answered start leaves a second in-flight start pending', async () => {
      const turns = new CodexSharedServerTurns()
      const first = Promise.withResolvers<unknown>()
      const second = Promise.withResolvers<unknown>()
      turns.trackStart('t', first.promise)
      turns.noteStarted('t', 'T1')
      first.resolve({})
      await first.promise
      await Promise.resolve()
      await Promise.resolve()
      turns.trackStart('t', second.promise)
      turns.observe('turn/started', { threadId: 't', turn: { id: 'T1' } })
      expect(turns.hasObservedStart('t', 'T1')).toBe(true)
      expect(turns.anyStartPending(['t'])).toBe(true)
    })
  })

  describe('on Windows', () => {
    it("ignores a process that only looks like the launcher's child because its pid was reused", async () => {
      const job = CodexSharedServerWindowsJob.create(
        {
          createKillOnCloseJob: () => ({ id: 'job' }),
          assignProcessToJob: () => true,
          isProcessInJob: (_job, pid) => pid !== 4000,
          terminateJob: () => true
        },
        async () => [
          // Its real parent exited long ago, and the launcher got that parent's pid.
          { pid: 4000, ppid: 5000, name: 'explorer.exe', creationTimeMs: 1_000 },
          { pid: 5000, ppid: 1, name: 'cmd.exe', creationTimeMs: 9_000 },
          { pid: 6000, ppid: 5000, name: 'node.exe', creationTimeMs: 9_001 },
          { pid: 7000, ppid: 6000, name: 'codex.exe', creationTimeMs: 9_002 }
        ]
      )!
      const { pool } = fakeCodex('ends', 'exited', true, { windowsJob: () => job })
      const conn = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
      expect(conn.closed).toBe(false)
    })
  })
})

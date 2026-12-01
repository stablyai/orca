import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_STALLED_TURN_SEND_REASON } from '../../../../shared/agent-session/delivery/agent-session-stalled-turn-send'
import { structuredMessageSteeringOptionsDiffer } from '../../../../shared/agent-session/options/codex-message-compiler'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { structuredAgentSessionDeliveryNotices } from '../../../../renderer/src/components/native-chat/session/structured/delivery/structured-agent-session-delivery-notices'
import {
  chat,
  fakeCodex,
  launch,
  startThread
} from '../../app-server/shared-servers/codex-shared-server-pool-fixture'
import { CodexBackgroundTaskTracker } from '../background-work/codex-background-task-tracker'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { isCodexSilentTurnSnapshotToolRunning } from './codex-silent-turn-activity'
import {
  attachCodexSilentTurnWatch,
  createCodexSilentTurnWatch,
  type CodexSilentTurnSession
} from './codex-silent-turn-watch'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { readCodexMessageSteeringInputs } from './codex-structured-message-options'
import { settleCodexSendsInEndedTurn } from './codex-structured-turn-end-settlement'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import { dispatchCodexTurn, startCodexTurn } from './codex-structured-turn-start'

function createFakeSession(overrides: Partial<CodexSilentTurnSession> = {}) {
  const requests: { method: string; params: Record<string, unknown> | undefined }[] = []
  let requestImpl: (
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number | null; onReply?: (result?: unknown) => void }
  ) => Promise<unknown> = async () => ({})
  const forceCloseUnexpected = vi.fn(async () => true)
  const subagentExecutions = new CodexSubagentExecutions()
  const backgroundTasks = new CodexBackgroundTaskTracker('thread-1', subagentExecutions)
  const session: CodexSilentTurnSession = {
    threadId: 'thread-1',
    fence: 1,
    acquisitionGeneration: 'gen-1',
    ended: false,
    activeTurnIds: new Set<string>(),
    abortedTurnIds: new Set<string>(),
    dispatchEchoes: createCodexDispatchEchoes(),
    turnOpenWaits: createCodexTurnOpenWaits(),
    connection: {
      pid: 123,
      closed: false,
      request: (method, params, options) => {
        requests.push({ method, params })
        return requestImpl(method, params, options)
      },
      notify: vi.fn(),
      respond: vi.fn(),
      respondWithError: vi.fn(),
      close: vi.fn(async () => true)
    },
    prompts: { sizes: { prompts: 0, journalBindings: 0 } },
    backgroundTasks,
    forceCloseUnexpected,
    ...overrides
  }
  return {
    session,
    requests,
    subagentExecutions,
    backgroundTasks,
    forceCloseUnexpected,
    setRequestImpl: (impl: typeof requestImpl) => {
      requestImpl = impl
    }
  }
}

describe('codex silent-turn keepalive recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('recovers a keepalive-only silent turn via turn/interrupt with zero timer churn or leaks', async () => {
    const fake = createFakeSession()
    const watch = createCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: () => fake.session,
      isCurrent: () => !fake.session.ended,
      budgetMs: 60_000,
      interruptTimeoutMs: 5_000,
      confirmMs: 5_000
    })

    fake.session.activeTurnIds?.add('turn-1')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-1' } })
    expect(vi.getTimerCount()).toBe(1)

    // Bare keepalives, retries, status pings, and userMessage echoes must not reset silence.
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(5_000)
      watch.observeNotification('thread-1', 'keepalive', { turnId: 'turn-1' })
      watch.observeNotification('thread-1', 'heartbeat', { turnId: 'turn-1' })
      watch.observeNotification('thread-1', 'error', { turnId: 'turn-1', willRetry: true })
      watch.observeNotification('thread-1', 'thread/status/changed', { status: { type: 'active' } })
      watch.observeNotification('thread-1', 'item/started', {
        turnId: 'turn-1',
        item: { id: 'u1', type: 'userMessage' }
      })
    }
    expect(fake.requests).toHaveLength(0)

    // Complete turn/interrupt and emit turn/completed promptly: recovers without closing server.
    fake.setRequestImpl(async (method) => {
      if (method === 'turn/interrupt') {
        fake.session.activeTurnIds?.delete('turn-1')
        watch.observeNotification('thread-1', 'turn/completed', {
          turn: { id: 'turn-1', status: 'interrupted' }
        })
        fake.session.turnOpenWaits.observe('thread-1', 'turn/completed', {
          turn: { id: 'turn-1', status: 'interrupted' }
        })
      }
      return {}
    })

    await vi.advanceTimersByTimeAsync(10_000)
    expect(fake.requests).toEqual([
      { method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-1' } }
    ])
    expect(fake.forceCloseUnexpected).not.toHaveBeenCalled()
    expect(watch.wasStalledTurn('turn-1')).toBe(true)
    expect(watch.holdsSteers()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    watch.dispose()
  })

  it('uses a dirty bit on genuine deltas without resetting timers per frame and escalates when interrupt gets no turn/completed', async () => {
    const fake = createFakeSession()
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const watch = createCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: () => fake.session,
      isCurrent: () => !fake.session.ended,
      budgetMs: 60_000,
      interruptTimeoutMs: 5_000,
      confirmMs: 5_000
    })

    fake.session.activeTurnIds?.add('turn-1')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-1' } })
    const initialTimerCalls = setTimeoutSpy.mock.calls.length

    // 100 streaming deltas only flip the dirty bit and create zero extra timers.
    for (let i = 0; i < 100; i++) {
      watch.observeNotification('thread-1', 'item/agentMessage/delta', {
        turnId: 'turn-1',
        delta: 'x'
      })
    }
    expect(setTimeoutSpy.mock.calls.length).toBe(initialTimerCalls)

    // First window sees the dirty bit and re-arms once without interrupting.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fake.requests).toHaveLength(0)
    expect(setTimeoutSpy.mock.calls.length).toBe(initialTimerCalls + 1)

    // Second silent window fires turn/interrupt; reject interrupt and omit turn/completed -> escalates cleanly.
    fake.setRequestImpl(async () => {
      throw new Error('request timed out')
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fake.requests).toEqual([
      { method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-1' } }
    ])
    expect(fake.forceCloseUnexpected).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(5_000)
    expect(fake.forceCloseUnexpected).toHaveBeenCalledTimes(1)
    expect(watch.holdsSteers()).toBe(true)
    watch.dispose()
    expect(vi.getTimerCount()).toBe(0)
    setTimeoutSpy.mockRestore()
  })

  it('does not interrupt active tools, approvals, commands, or child workers and keeps zero timers while held', async () => {
    const fake = createFakeSession()
    const watch = createCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: () => fake.session,
      isCurrent: () => !fake.session.ended,
      budgetMs: 30_000,
      interruptTimeoutMs: 5_000,
      confirmMs: 5_000
    })

    // Historical subagents must not hold live silence detection.
    fake.subagentExecutions.register('child-old', 'Old helper', 'thread-1', undefined, {
      historical: true
    })
    expect(fake.backgroundTasks.hasWorkingChildren()).toBe(false)

    fake.session.activeTurnIds?.add('turn-1')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-1' } })
    expect(vi.getTimerCount()).toBe(1)

    // Long-running command execution pauses the timer (0 timers while held).
    watch.observeNotification('thread-1', 'item/started', {
      turnId: 'turn-1',
      item: { id: 'cmd-1', type: 'commandExecution', status: 'inProgress', command: 'sleep 120' }
    })
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(180_000)
    expect(fake.requests).toHaveLength(0)

    // Open approval prompt holds silence even after the tool item completes.
    fake.session.prompts = { sizes: { prompts: 1, journalBindings: 1 } }
    watch.observeNotification('thread-1', 'item/completed', {
      turnId: 'turn-1',
      item: { id: 'cmd-1', type: 'commandExecution', status: 'completed' }
    })
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fake.requests).toHaveLength(0)

    // Active child worker holds silence after approval resolves.
    fake.session.prompts = { sizes: { prompts: 0, journalBindings: 0 } }
    fake.subagentExecutions.register('child-live', 'Worker', 'thread-1')
    watch.observeAnswer()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fake.requests).toHaveLength(0)

    // Once the child worker closes, the silence timer re-arms and catches a subsequent stall.
    fake.subagentExecutions.closeThread('child-live')
    watch.syncHolds()
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fake.requests).toEqual([
      { method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-1' } }
    ])
    watch.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('seeds running sleep and imageGeneration tools on kept reattach snapshots', () => {
    expect(
      isCodexSilentTurnSnapshotToolRunning({
        id: 'sleep-1',
        type: 'sleep',
        durationMs: 60_000
      })
    ).toBe(true)
    expect(
      isCodexSilentTurnSnapshotToolRunning({
        id: 'img-1',
        type: 'imageGeneration',
        status: 'in_progress'
      })
    ).toBe(true)

    const fake = createFakeSession()
    fake.session.activeTurnIds?.add('turn-kept')
    const sessions = new Map<string, CodexSession>([['sess-1', fake.session as CodexSession]])
    attachCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: fake.session as CodexSession,
      sessions,
      deps: { silentTurnBudgetMs: 10_000 },
      keptTurns: [
        {
          threadId: 'thread-1',
          turnId: 'turn-kept',
          status: 'inProgress',
          items: [{ id: 'img-1', type: 'imageGeneration', status: 'generating' }],
          startedAt: null,
          completedAt: null
        }
      ]
    })
    expect(vi.getTimerCount()).toBe(0)
    ;(fake.session as CodexSession).silentTurnWatch?.dispose()
  })

  it('cancels immediately on explicit Stop with zero double-stop or leaked timers', async () => {
    const fake = createFakeSession()
    const watch = createCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: () => fake.session,
      isCurrent: () => !fake.session.ended,
      budgetMs: 30_000,
      interruptTimeoutMs: 5_000,
      confirmMs: 5_000
    })

    fake.session.activeTurnIds?.add('turn-1')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-1' } })
    expect(vi.getTimerCount()).toBe(1)

    watch.noteExplicitStop('turn-1')
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fake.requests).toHaveLength(0)
    expect(fake.forceCloseUnexpected).not.toHaveBeenCalled()

    // Explicit Stop mid-recovery also aborts unconfirmed escalation.
    fake.session.activeTurnIds?.add('turn-2')
    let resolveInterrupt!: () => void
    fake.setRequestImpl(
      () =>
        new Promise((resolve) => {
          resolveInterrupt = () => resolve({})
        })
    )
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-2' } })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fake.requests).toHaveLength(1)

    watch.noteExplicitStop('turn-2')
    resolveInterrupt()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(fake.forceCloseUnexpected).not.toHaveBeenCalled()
    expect(watch.wasStalledTurn('turn-2')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    watch.dispose()
  })

  it('retains queued steers during recovery and delivers follow-up input exactly once after settlement', async () => {
    const fake = createFakeSession()
    const watch = createCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: () => fake.session,
      isCurrent: () => !fake.session.ended,
      budgetMs: 10_000,
      interruptTimeoutMs: 5_000,
      confirmMs: 5_000
    })

    const session = fake.session as unknown as CodexSession
    session.silentTurnWatch = watch
    session.options = new Map()
    session.reportedOptions = {}
    session.appliedTurnInputOptions = { model: 'gpt-5', interactionMode: 'default' }
    session.activeTurnIds?.add('turn-1')
    session.dispatchEchoes.opened('thread-1', 'turn-1')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-1' } })

    let releaseInterrupt!: () => void
    fake.setRequestImpl(async (method) => {
      if (method === 'turn/interrupt') {
        await new Promise<void>((resolve) => {
          releaseInterrupt = resolve
        })
        return {}
      }
      if (method === 'turn/start') {
        return { turn: { id: 'turn-2' } }
      }
      return {}
    })

    // Trigger silent recovery; steering inputs now block queued sends from steering into turn-1.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(watch.holdsSteers()).toBe(true)
    const steeringInputs = readCodexMessageSteeringInputs(session, {
      fence: 1,
      acquisitionGeneration: 'gen-1'
    })
    expect(steeringInputs).toEqual({ kind: 'codex-no-steer' })
    expect(structuredMessageSteeringOptionsDiffer(steeringInputs, undefined)).toBe(true)

    // A follow-up dispatch waits on the steer gate rather than steering into turn-1.
    const followUp = startCodexTurn(session, {
      clientMessageId: 'msg-followup',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'next prompt' }] },
      isCurrent: () => !session.ended
    })
    await Promise.resolve()
    expect(fake.requests.filter((r) => r.method === 'turn/steer')).toHaveLength(0)
    expect(fake.requests.filter((r) => r.method === 'turn/start')).toHaveLength(0)

    // Complete turn-1 -> follow-up delivers exactly once as a fresh turn/start.
    releaseInterrupt()
    session.activeTurnIds?.delete('turn-1')
    watch.observeNotification('thread-1', 'turn/completed', {
      turn: { id: 'turn-1', status: 'interrupted' }
    })
    session.turnOpenWaits.observe('thread-1', 'turn/completed', {
      turn: { id: 'turn-1', status: 'interrupted' }
    })

    const result = await followUp
    expect(result).toEqual({ turnId: 'turn-2', via: 'start' })
    expect(fake.requests.filter((r) => r.method === 'turn/steer')).toHaveLength(0)
    expect(fake.requests.filter((r) => r.method === 'turn/start')).toHaveLength(1)

    // If a session exits while a send waits at the steer gate, it is not written to the dead server.
    session.activeTurnIds?.add('turn-2')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-2' } })
    await vi.advanceTimersByTimeAsync(10_000)
    const waitingSend = startCodexTurn(session, {
      clientMessageId: 'msg-after-exit',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'retry on fresh' }] },
      isCurrent: () => !session.ended
    })
    session.ended = true
    watch.dispose()
    await expect(waitingSend).rejects.toBeInstanceOf(StructuredAgentSessionInputNotAdmitted)
    expect(fake.requests.filter((r) => r.method === 'turn/start')).toHaveLength(1)
  })

  it('settles already-bound sends in a stalled turn as unknown without automatic resend', async () => {
    const fake = createFakeSession()
    const watch = createCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: () => fake.session,
      isCurrent: () => !fake.session.ended,
      budgetMs: 10_000
    })
    const session = fake.session as unknown as CodexSession
    session.silentTurnWatch = watch
    session.options = new Map()
    session.reportedOptions = {}
    session.activeTurnIds?.add('turn-1')
    session.dispatchEchoes.opened('thread-1', 'turn-1')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-1' } })

    session.dispatchEchoes.arm('msg-1')
    session.dispatchEchoes.bindTurn('msg-1', 'thread-1', 'turn-1', 'start')

    await vi.advanceTimersByTimeAsync(10_000)
    const late: unknown[] = []
    settleCodexSendsInEndedTurn(
      session,
      {
        sessionId: 'sess-1',
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'interrupted' } }
      },
      (settlement) => {
        late.push(settlement)
      }
    )
    expect(late).toEqual([
      {
        sessionId: 'sess-1',
        clientMessageId: 'msg-1',
        state: 'unknown',
        reason: AGENT_SESSION_STALLED_TURN_SEND_REASON
      }
    ])

    // Late bindTurn after an already-ended stalled turn also reports unknown.
    fake.setRequestImpl(async () => ({ turn: { id: 'turn-1' } }))
    const outcome = await dispatchCodexTurn(
      {
        ...session,
        activeTurnIds: new Set(),
        silentTurnWatch: { ...watch, holdsSteers: () => false }
      },
      {
        sessionId: 'sess-1',
        clientMessageId: 'msg-2',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'late' }] }
      },
      5_000
    )
    expect(outcome).toEqual({ state: 'unknown', reason: AGENT_SESSION_STALLED_TURN_SEND_REASON })

    const notices = structuredAgentSessionDeliveryNotices({
      pending: [],
      submissions: [
        {
          clientMessageId: 'msg-1',
          dispatchState: 'unknown',
          reason: AGENT_SESSION_STALLED_TURN_SEND_REASON
        } as never
      ],
      agentName: 'Codex',
      startFailures: []
    })
    expect(notices.size).toBe(1)
    watch.dispose()
  })

  it('cleans up zero timers and listeners across N=100 and N=1,000 turn lifecycles', async () => {
    for (const count of [100, 1_000]) {
      const fake = createFakeSession()
      const watch = createCodexSilentTurnWatch({
        sessionId: `sess-${count}`,
        session: () => fake.session,
        isCurrent: () => !fake.session.ended,
        budgetMs: 60_000
      })

      for (let i = 0; i < count; i++) {
        const turnId = `turn-${i}`
        fake.session.activeTurnIds?.add(turnId)
        watch.observeNotification('thread-1', 'turn/started', { turn: { id: turnId } })
        watch.observeNotification('thread-1', 'item/agentMessage/delta', { turnId, delta: 'a' })
        if (i % 2 === 0) {
          fake.session.activeTurnIds?.delete(turnId)
          watch.observeNotification('thread-1', 'turn/completed', {
            turn: { id: turnId, status: 'completed' }
          })
        } else {
          watch.noteExplicitStop(turnId)
          fake.session.activeTurnIds?.delete(turnId)
          watch.observeNotification('thread-1', 'turn/completed', {
            turn: { id: turnId, status: 'interrupted' }
          })
        }
      }
      expect(vi.getTimerCount()).toBe(0)

      // Aborted steer-gate waiters detach cleanly without leaking.
      fake.session.activeTurnIds?.add('turn-stall')
      watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-stall' } })
      await vi.advanceTimersByTimeAsync(60_000)
      for (let i = 0; i < count; i++) {
        const ac = new AbortController()
        const wait = watch.waitUntilSteerGateClears(ac.signal)
        ac.abort(new Error('cancelled'))
        await expect(wait).rejects.toThrow('cancelled')
      }
      watch.dispose()
      expect(vi.getTimerCount()).toBe(0)
    }
  })

  it('retries an unconfirmed shared-lease failure automatically when its sibling leaves', async () => {
    const { servers, pool } = fakeCodex('ignored')
    const a = chat()
    const b = chat()
    const connA = await pool.open(launch(), a.handlers, { sessionId: 'a', skillRoots: [] })
    const connB = await pool.open(launch(), b.handlers, { sessionId: 'b', skillRoots: [] })
    const threadA = await startThread(connA)
    await startThread(connB)
    servers[0]!.handlers.onNotification?.('turn/started', {
      threadId: threadA,
      turn: { id: 'turn-stuck' }
    })

    const failed = connA.failUnexpected!(new Error('stalled'))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await failed).toBe(false)
    expect(a.exits).toHaveLength(0)
    expect(connB.closed).toBe(false)

    // Once the sibling closes, releaseMayProve wakes and stopIfAlone retires the draining server.
    await connB.close()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(a.exits).toHaveLength(1)
    expect(a.exits[0]?.expected).toBe(true)
    await pool.open(launch(), chat().handlers, { sessionId: 'c', skillRoots: [] })
    expect(servers).toHaveLength(2)
  })
})

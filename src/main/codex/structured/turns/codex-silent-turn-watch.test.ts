import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_STALLED_TURN_SEND_REASON } from '../../../../shared/agent-session/delivery/agent-session-stalled-turn-send'
import { structuredMessageSteeringOptionsDiffer } from '../../../../shared/agent-session/options/codex-message-compiler'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { CodexBackgroundTaskTracker } from '../background-work/codex-background-task-tracker'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import { CodexPromptRegistry } from '../prompts/codex-prompt-registry'
import { cancelCodexStructuredTurn } from '../prompts/codex-structured-prompt-ownership'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { isCodexSilentTurnSnapshotToolRunning } from './codex-silent-turn-activity'
import { createCodexSilentTurnWatch } from './codex-silent-turn-watch'
import { attachCodexSilentTurnWatch } from './codex-silent-turn-watch-attach'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { readCodexMessageSteeringInputs } from './codex-structured-message-options'
import { settleCodexSendsInEndedTurn } from './codex-structured-turn-end-settlement'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import { dispatchCodexTurn, startCodexTurn } from './codex-structured-turn-start'

function createFakeSession(overrides: Partial<CodexSession> = {}) {
  const requests: { method: string; params: Record<string, unknown> | undefined }[] = []
  let requestImpl: (
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number | null; onReply?: (result?: unknown) => void }
  ) => Promise<unknown> = async () => ({})
  const forceCloseUnexpected = vi.fn(async () => true)
  const subagentExecutions = new CodexSubagentExecutions()
  const backgroundTasks = new CodexBackgroundTaskTracker('thread-1', subagentExecutions)
  const prompts = new CodexPromptRegistry()
  const session: CodexSession = {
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
    prompts,
    options: new Map(),
    reportedOptions: {},
    translator: null,
    backgroundTasks,
    forceCloseUnexpected,
    ...overrides
  }
  return {
    session,
    requests,
    prompts,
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

    // Bare keepalives, empty deltas, retries, status pings, and userMessage echoes must not reset silence.
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(5_000)
      watch.observeNotification('thread-1', 'keepalive', { turnId: 'turn-1' })
      watch.observeNotification('thread-1', 'heartbeat', { turnId: 'turn-1' })
      watch.observeNotification('thread-1', 'item/agentMessage/delta', {
        turnId: 'turn-1',
        delta: ''
      })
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

    // Historical subagents (even if re-announced later) must not hold live silence detection.
    fake.subagentExecutions.register('child-old', 'Old helper', 'thread-1', undefined, {
      historical: true
    })
    fake.subagentExecutions.register('child-old', 'Old helper', 'thread-1')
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
    const prompt = fake.prompts.register({
      id: 'req-1',
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'cmd-2' }
    })!
    watch.observeNotification('thread-1', 'item/completed', {
      turnId: 'turn-1',
      item: { id: 'cmd-1', type: 'commandExecution', status: 'completed' }
    })
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fake.requests).toHaveLength(0)

    // Server-resolved approvals retire from CodexPromptRegistry and re-arm silence detection.
    watch.observeNotification('thread-1', 'serverRequest/resolved', {
      threadId: 'thread-1',
      requestId: prompt.requestId
    })
    expect(fake.prompts.sizes.prompts).toBe(0)
    expect(vi.getTimerCount()).toBe(1)

    // Active child worker pauses silence again until it closes.
    fake.subagentExecutions.register('child-live', 'Worker', 'thread-1')
    watch.syncHolds()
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
        status: 'inProgress',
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
    const sessions = new Map<string, CodexSession>([['sess-1', fake.session]])
    attachCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: fake.session,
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
    fake.session.silentTurnWatch?.dispose()
  })

  it('does not hold silence for a completed status-free sleep item on reattach', async () => {
    const fake = createFakeSession()
    fake.session.activeTurnIds?.add('turn-kept')
    const sessions = new Map<string, CodexSession>([['sess-1', fake.session]])
    attachCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: fake.session,
      sessions,
      deps: { silentTurnBudgetMs: 10_000 },
      keptTurns: [
        {
          threadId: 'thread-1',
          turnId: 'turn-kept',
          status: 'inProgress',
          items: [{ id: 'sleep-done', type: 'sleep', durationMs: 1000 }],
          startedAt: null,
          completedAt: null
        }
      ]
    })
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fake.requests).toEqual([
      { method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-kept' } }
    ])
    fake.session.silentTurnWatch?.dispose()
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

    const session = fake.session
    session.silentTurnWatch = watch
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
    const session = fake.session
    session.silentTurnWatch = watch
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
    watch.dispose()
  })

  it('shares an in-flight recovery interrupt with targeted Stop, releases steers, and keeps child-prompt cancels scoped', async () => {
    const fake = createFakeSession()
    const watch = createCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: () => fake.session,
      isCurrent: () => !fake.session.ended,
      budgetMs: 30_000,
      interruptTimeoutMs: 5_000,
      confirmMs: 5_000
    })
    fake.session.silentTurnWatch = watch
    const sessions = new Map<string, CodexSession>([['sess-1', fake.session]])

    // Cancelling a child prompt or non-interrupt cancelTurn must not disable root silence recovery.
    fake.session.activeTurnIds?.add('turn-root')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-root' } })
    const childPrompt = fake.prompts.register({
      id: 'child-req',
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'child-thread', turnId: 'child-turn', itemId: 'child-cmd' }
    })!
    fake.prompts.bindJournalItemId('journal-child-prompt', 'child-thread', childPrompt.promptKey)
    const childCancel = await cancelCodexStructuredTurn({
      request: {
        sessionId: 'sess-1',
        fence: 1,
        turnId: 'turn-root',
        prompt: { itemId: 'journal-child-prompt' }
      },
      sessions
    })
    expect(childCancel).toEqual({ cancelled: true })
    expect(fake.requests).toEqual([
      { method: 'turn/interrupt', params: { threadId: 'child-thread', turnId: 'child-turn' } }
    ])
    fake.prompts.forget(childPrompt)
    watch.syncHolds()

    // Root turn later stalls; targeted Stop joins the pending interrupt (zero double-stop) and releases steers.
    let resolveInterrupt!: () => void
    fake.setRequestImpl(
      () =>
        new Promise((resolve) => {
          resolveInterrupt = () => resolve({})
        })
    )
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fake.requests.filter((r) => r.params?.turnId === 'turn-root')).toHaveLength(1)

    const targetedStop = cancelCodexStructuredTurn({
      request: { sessionId: 'sess-1', fence: 1, turnId: 'turn-root' },
      sessions
    })
    expect(fake.requests.filter((r) => r.params?.turnId === 'turn-root')).toHaveLength(1)
    expect(watch.holdsSteers()).toBe(false)
    expect(watch.blocksSteer('turn-root')).toBe(false)

    resolveInterrupt()
    expect(await targetedStop).toEqual({ cancelled: true, turnId: 'turn-root' })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(fake.forceCloseUnexpected).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    watch.dispose()
  })

  it('waits the remaining confirmMs budget when thread/status/changed idle arrives before turn/completed', async () => {
    const fake = createFakeSession()
    const watch = createCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: () => fake.session,
      isCurrent: () => !fake.session.ended,
      budgetMs: 10_000,
      interruptTimeoutMs: 5_000,
      confirmMs: 10_000
    })

    // Case 1: idle arrives 1ms after interrupt ack, turn/completed arrives 500ms later -> zero force-close.
    fake.session.activeTurnIds?.add('turn-1')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-1' } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fake.requests).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1)
    fake.session.turnOpenWaits.observe('thread-1', 'thread/status/changed', {
      threadId: 'thread-1',
      status: { type: 'idle' }
    })
    await vi.advanceTimersByTimeAsync(500)
    expect(fake.forceCloseUnexpected).not.toHaveBeenCalled()

    fake.session.activeTurnIds?.delete('turn-1')
    watch.observeNotification('thread-1', 'turn/completed', {
      threadId: 'thread-1',
      turn: { id: 'turn-1', status: 'interrupted' }
    })
    fake.session.turnOpenWaits.observe('thread-1', 'turn/completed', {
      threadId: 'thread-1',
      turn: { id: 'turn-1', status: 'interrupted' }
    })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(fake.forceCloseUnexpected).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)

    // Case 2: idle arrives 1ms after interrupt ack, turn/completed never arrives -> force-close only after full confirmMs.
    fake.session.activeTurnIds?.add('turn-2')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-2' } })
    await vi.advanceTimersByTimeAsync(10_000)
    await vi.advanceTimersByTimeAsync(1)
    fake.session.turnOpenWaits.observe('thread-1', 'thread/status/changed', {
      threadId: 'thread-1',
      status: { type: 'idle' }
    })
    await vi.advanceTimersByTimeAsync(9_998)
    expect(fake.forceCloseUnexpected).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(fake.forceCloseUnexpected).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    watch.dispose()
  })

  it('protects running webSearch items without status on reattach and skips completed or timestamp-free compaction items', async () => {
    const fake = createFakeSession()
    const sessions = new Map<string, CodexSession>([['sess-1', fake.session]])
    fake.session.activeTurnIds?.add('turn-reattach')

    // Running webSearch (no status, no action) holds silence until completed.
    attachCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: fake.session,
      sessions,
      deps: { silentTurnBudgetMs: 10_000, silentTurnConfirmMs: 5_000 },
      keptTurns: [
        {
          threadId: 'thread-1',
          turnId: 'turn-reattach',
          status: 'inProgress',
          items: [{ id: 'ws-1', type: 'webSearch', query: 'orca' }],
          startedAt: null,
          completedAt: null
        }
      ]
    })
    const watch = fake.session.silentTurnWatch!
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fake.requests).toHaveLength(0)

    watch.observeNotification('thread-1', 'item/completed', {
      item: { id: 'ws-1', type: 'webSearch', query: 'orca', action: { type: 'search' } }
    })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fake.requests).toEqual([
      { method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-reattach' } }
    ])
    fake.session.activeTurnIds?.delete('turn-reattach')
    watch.observeNotification('thread-1', 'turn/completed', {
      threadId: 'thread-1',
      turn: { id: 'turn-reattach', status: 'interrupted' }
    })
    watch.dispose()

    // Completed webSearch (action present) and timestamp-free contextCompaction must NOT hold silence.
    const fakeDone = createFakeSession()
    const doneSessions = new Map<string, CodexSession>([['sess-2', fakeDone.session]])
    fakeDone.session.activeTurnIds?.add('turn-done-items')
    attachCodexSilentTurnWatch({
      sessionId: 'sess-2',
      session: fakeDone.session,
      sessions: doneSessions,
      deps: { silentTurnBudgetMs: 10_000, silentTurnConfirmMs: 5_000 },
      keptTurns: [
        {
          threadId: 'thread-1',
          turnId: 'turn-done-items',
          status: 'inProgress',
          items: [
            { id: 'ws-2', type: 'webSearch', query: 'orca', action: { type: 'search' } },
            { id: 'cc-2', type: 'contextCompaction' }
          ],
          startedAt: null,
          completedAt: null
        }
      ]
    })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fakeDone.requests).toEqual([
      { method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-done-items' } }
    ])
    fakeDone.session.activeTurnIds?.delete('turn-done-items')
    fakeDone.session.silentTurnWatch?.observeNotification('thread-1', 'turn/completed', {
      threadId: 'thread-1',
      turn: { id: 'turn-done-items', status: 'interrupted' }
    })
    expect(vi.getTimerCount()).toBe(0)
    fakeDone.session.silentTurnWatch?.dispose()
  })

  it('clears unknown subagent holds when closeAgent completes with notFound', async () => {
    const fake = createFakeSession()
    const watch = createCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: () => fake.session,
      isCurrent: () => !fake.session.ended,
      budgetMs: 10_000,
      interruptTimeoutMs: 5_000,
      confirmMs: 5_000
    })
    fake.session.silentTurnWatch = watch

    // closeAgent start registers its receiver; notFound completion must retire unknownExecution.
    const startEvent = {
      method: 'item/started',
      threadId: 'thread-1',
      params: {
        item: {
          id: 'close-1',
          type: 'collabAgentToolCall',
          tool: 'closeAgent',
          status: 'inProgress',
          receiverThreadIds: ['missing-child']
        }
      }
    }
    fake.session.backgroundTasks.observe(startEvent)
    expect(fake.session.backgroundTasks.hasProtectedWork()).toBe(true)

    const completedEvent = {
      method: 'item/completed',
      threadId: 'thread-1',
      params: {
        item: {
          id: 'close-1',
          type: 'collabAgentToolCall',
          tool: 'closeAgent',
          status: 'completed',
          receiverThreadIds: ['missing-child'],
          agentsStates: { 'missing-child': { status: 'notFound' } }
        }
      }
    }
    fake.session.backgroundTasks.observe(completedEvent)
    expect(fake.session.backgroundTasks.hasProtectedWork()).toBe(false)

    // Subsequent silent parent turn recovers normally instead of staying held forever.
    fake.session.activeTurnIds?.add('turn-after-notfound')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-after-notfound' } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fake.requests).toEqual([
      { method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-after-notfound' } }
    ])
    fake.session.activeTurnIds?.delete('turn-after-notfound')
    watch.observeNotification('thread-1', 'turn/completed', {
      threadId: 'thread-1',
      turn: { id: 'turn-after-notfound', status: 'interrupted' }
    })
    expect(vi.getTimerCount()).toBe(0)
    watch.dispose()
  })

  it('ends a known-working child when closeAgent completes with notFound', () => {
    const fake = createFakeSession()
    fake.subagentExecutions.register('working-child', 'helper')
    fake.backgroundTasks.observe({
      method: 'turn/started',
      threadId: 'working-child',
      params: { turn: { id: 'child-turn' } }
    })
    expect(fake.backgroundTasks.hasWorkingChildren()).toBe(true)
    fake.backgroundTasks.drainChildWorkEvidence(1)

    fake.backgroundTasks.observe({
      method: 'item/completed',
      threadId: 'thread-1',
      params: {
        item: {
          id: 'close-2',
          type: 'collabAgentToolCall',
          tool: 'closeAgent',
          status: 'completed',
          receiverThreadIds: ['working-child'],
          agentsStates: { 'working-child': { status: 'notFound' } }
        }
      }
    })
    expect(fake.backgroundTasks.hasProtectedWork()).toBe(false)
    expect(fake.backgroundTasks.drainChildWorkEvidence(2)).toEqual([
      expect.objectContaining({
        type: 'ended',
        handle: { idKind: 'thread_id', id: 'working-child', runId: 'child-turn' }
      })
    ])
  })

  it('ignores duplicate thread/tokenUsage/updated notifications while honoring genuinely changing totals', async () => {
    const fake = createFakeSession()
    const watch = createCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: () => fake.session,
      isCurrent: () => !fake.session.ended,
      budgetMs: 60_000,
      interruptTimeoutMs: 5_000,
      confirmMs: 5_000
    })

    // Turn 1: advancing token counts count as genuine progress and never falsely interrupt.
    fake.session.activeTurnIds?.add('turn-progress')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-progress' } })
    for (let step = 1; step <= 4; step += 1) {
      await vi.advanceTimersByTimeAsync(30_000)
      watch.observeNotification('thread-1', 'thread/tokenUsage/updated', {
        threadId: 'thread-1',
        tokenUsage: { total: { totalTokens: 1_000 + step * 50 }, last: { totalTokens: 500 + step } }
      })
    }
    expect(fake.requests).toHaveLength(0)
    fake.session.activeTurnIds?.delete('turn-progress')
    watch.observeNotification('thread-1', 'turn/completed', {
      threadId: 'thread-1',
      turn: { id: 'turn-progress', status: 'completed' }
    })

    // Turn 2: identical repeated tokenUsage every 5s must NOT postpone recovery.
    fake.session.activeTurnIds?.add('turn-dup-usage')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-dup-usage' } })
    for (let i = 0; i < 12; i += 1) {
      await vi.advanceTimersByTimeAsync(5_000)
      watch.observeNotification('thread-1', 'thread/tokenUsage/updated', {
        threadId: 'thread-1',
        tokenUsage: { total: { totalTokens: 1_200 }, last: { totalTokens: 504 } }
      })
    }
    expect(fake.requests).toEqual([
      { method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-dup-usage' } }
    ])
    fake.session.activeTurnIds?.delete('turn-dup-usage')
    watch.observeNotification('thread-1', 'turn/completed', {
      threadId: 'thread-1',
      turn: { id: 'turn-dup-usage', status: 'interrupted' }
    })
    expect(vi.getTimerCount()).toBe(0)
    watch.dispose()
  })
})

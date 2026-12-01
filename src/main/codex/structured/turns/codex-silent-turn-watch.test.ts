import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { AGENT_SESSION_STALLED_TURN_SEND_REASON } from '../../../../shared/agent-session/delivery/agent-session-stalled-turn-send'
import { structuredMessageSteeringOptionsDiffer } from '../../../../shared/agent-session/options/codex-message-compiler'
import {
  CodexPromptRegistry,
  CODEX_COMMAND_APPROVAL_METHOD,
  CODEX_USER_INPUT_METHOD
} from '../prompts/codex-prompt-registry'
import { answerCodexPrompt } from '../prompts/codex-structured-prompt-replies'
import { CodexBackgroundTaskTracker } from '../background-work/codex-background-task-tracker'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { createCodexDispatchEchoes, readCodexDispatchEcho } from './codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import { settleCodexSendsInEndedTurn } from './codex-structured-turn-end-settlement'
import { dispatchCodexTurn } from './codex-structured-turn-start'
import { readCodexMessageSteeringInputs } from './codex-structured-message-options'
import type { CodexTurnHost, CodexTurnInput } from './codex-structured-turn-contract'
import {
  createCodexSteerGateWaiters,
  syncCodexSilentTurnRecoveryState
} from './codex-silent-turn-escalation'
import {
  CODEX_SILENT_TURN_BUDGET_MS,
  CODEX_SILENT_TURN_CONFIRM_MS,
  CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS,
  createCodexSilentTurnWatch
} from './codex-silent-turn-watch'

const SESSION_ID = 'session-1'
const THREAD_ID = 'thread-1'
const TURN_ID = 'turn-1'
const MINUTE = 60_000

/** Real echo, open-wait, prompt and background-task bookkeeping; only the Codex connection is scripted. */
function createHarness(options?: {
  interrupt?: 'confirms' | 'confirms-without-event' | 'never-answers' | 'refused'
  shared?: boolean
  keptStateUnproven?: boolean
}) {
  const mode = options?.interrupt ?? 'confirms'
  const onDispatchSettledLate = vi.fn()
  const forceCloseUnexpected = vi.fn(async () => true)
  const quarantine = vi.fn()
  const clearQuarantine = vi.fn()
  const dispatchEchoes = createCodexDispatchEchoes()
  const turnOpenWaits = createCodexTurnOpenWaits()
  const prompts = new CodexPromptRegistry()
  const subagents = new CodexSubagentExecutions()
  const backgroundTasks = new CodexBackgroundTaskTracker(THREAD_ID, subagents)
  const activeTurnIds = new Set<string>()
  const abortedTurnIds = new Set<string>()
  let current = true
  const request = vi.fn(
    (
      method: string,
      params?: Record<string, unknown>,
      requestOptions?: { timeoutMs?: number }
    ): Promise<unknown> => {
      if (method !== 'turn/interrupt') {
        return Promise.resolve({})
      }
      if (mode === 'never-answers') {
        return new Promise((_, reject) =>
          setTimeout(() => reject(new Error('timed out')), requestOptions?.timeoutMs)
        )
      }
      if (mode === 'refused') {
        return Promise.reject(new Error('interrupt transport failed'))
      }
      if (mode === 'confirms') {
        queueMicrotask(() => complete(String(params?.turnId), 'interrupted'))
      }
      return Promise.resolve({})
    }
  )
  const rawSession = {
    threadId: THREAD_ID,
    fence: 20,
    acquisitionGeneration: 'gen-1',
    ended: false,
    activeTurnIds,
    abortedTurnIds,
    dispatchEchoes,
    turnOpenWaits,
    prompts,
    backgroundTasks,
    options: new Map<string, string>(),
    appliedTurnOptions: { model: 'gpt-5', effort: 'high' },
    appliedTurnInputOptions: { model: 'gpt-5', effort: 'high' },
    reportedOptions: { model: 'gpt-5', effort: 'high' },
    ...(options?.keptStateUnproven ? { keptStateUnproven: true } : {}),
    forceCloseUnexpected,
    connection: {
      closed: false,
      request,
      respond: vi.fn(),
      ...(options?.shared
        ? {
            sharedRecovery: {
              quarantine,
              clearQuarantine,
              setProtectedWorkload: vi.fn(),
              noteStateChanged: vi.fn()
            }
          }
        : {})
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests read only these session fields.
  const session = rawSession as unknown as CodexSession
  const watch = createCodexSilentTurnWatch({
    sessionId: SESSION_ID,
    session: () => session,
    isCurrent: () => current
  })
  session.silentTurnWatch = watch

  // Mirrors the adapter: prompt resolution, turn bookkeeping, watch, settlement, background tasks.
  const frame = (method: string, params: Record<string, unknown>, threadId = THREAD_ID): void => {
    if (method === 'serverRequest/resolved') {
      const requestId = params.requestId
      if (typeof requestId === 'number' || typeof requestId === 'string') {
        prompts.resolveRequest(requestId, threadId)
      }
    }
    const turnId = readCodexTurnId(params)
    if (threadId === THREAD_ID && turnId && method === 'turn/started') {
      activeTurnIds.add(turnId)
      dispatchEchoes.opened(THREAD_ID, turnId)
    }
    if (threadId === THREAD_ID && turnId && method === 'turn/completed') {
      activeTurnIds.delete(turnId)
      abortedTurnIds.delete(turnId)
    }
    turnOpenWaits.observe(THREAD_ID, method, { threadId, ...params })
    watch.observeNotification(threadId, method, { threadId, ...params })
    settleCodexSendsInEndedTurn(
      session,
      { sessionId: SESSION_ID, method, params: { threadId, ...params } },
      onDispatchSettledLate
    )
    const bgChanged = backgroundTasks.observe(
      { threadId, method, params: { threadId, ...params } },
      prompts.takeAbandonedCommands()
    )
    if (bgChanged) {
      watch.syncHolds()
    }
  }
  function complete(turnId = TURN_ID, status = 'interrupted'): void {
    frame('turn/completed', { turn: { id: turnId, status } })
  }
  const start = (turnId = TURN_ID): void => frame('turn/started', { turn: { id: turnId } })
  const steer = (clientMessageId: string, turnId = TURN_ID, text = 'follow up'): void => {
    dispatchEchoes.arm(clientMessageId, Date.now())
    dispatchEchoes.expect(clientMessageId, THREAD_ID, 'steer', [{ type: 'text', text }], turnId)
    dispatchEchoes.bindTurn(clientMessageId, THREAD_ID, turnId, 'steer')
  }
  const interrupts = () => request.mock.calls.filter(([method]) => method === 'turn/interrupt')

  return {
    session,
    watch,
    request,
    prompts,
    subagents,
    backgroundTasks,
    dispatchEchoes,
    activeTurnIds,
    onDispatchSettledLate,
    forceCloseUnexpected,
    quarantine,
    clearQuarantine,
    frame,
    start,
    complete,
    steer,
    interrupts,
    setCurrent: (value: boolean) => {
      current = value
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('CodexSilentTurnWatch', () => {
  it('interrupts keepalive-only silence without hang-watch exemption; non-progress frames never extend it', async () => {
    const h = createHarness()
    h.start()
    for (let elapsed = MINUTE; elapsed < CODEX_SILENT_TURN_BUDGET_MS; elapsed += MINUTE) {
      await vi.advanceTimersByTimeAsync(MINUTE)
      h.frame('codex.keepalive', {})
      h.frame('thread/status/changed', { status: { type: 'active' } })
      h.frame('account/rateLimits/updated', {})
      h.frame('item/completed', {
        turnId: TURN_ID,
        item: { id: `user-${elapsed}`, type: 'userMessage' }
      })
      h.frame('error', { turnId: TURN_ID, willRetry: true, error: { message: 'reconnecting' } })
    }
    expect(h.interrupts()).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(h.interrupts()).toEqual([
      [
        'turn/interrupt',
        { threadId: THREAD_ID, turnId: TURN_ID },
        { timeoutMs: CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS }
      ]
    ])
    expect(h.activeTurnIds.has(TURN_ID)).toBe(false)
  })

  it('ignores sibling-thread and previous-turn output, while live background commands suspend the budget', async () => {
    const h = createHarness()
    h.start('turn-1')
    h.frame('item/started', {
      turnId: 'turn-1',
      item: { id: 'bg-cmd', type: 'commandExecution', status: 'inProgress', processId: 'p1' }
    })
    h.complete('turn-1', 'completed')

    // Live background command from turn-1 suspends turn-2's silence budget with zero timers.
    h.start('turn-2')
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(2 * CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.interrupts()).toHaveLength(0)

    // Completing the background command re-arms turn-2; late foreign output never extends it.
    h.frame('item/completed', {
      turnId: 'turn-1',
      item: { id: 'bg-cmd', type: 'commandExecution', status: 'completed', processId: 'p1' }
    })
    expect(vi.getTimerCount()).toBe(1)
    for (let elapsed = MINUTE; elapsed < CODEX_SILENT_TURN_BUDGET_MS; elapsed += MINUTE) {
      await vi.advanceTimersByTimeAsync(MINUTE)
      h.frame('item/commandExecution/outputDelta', { turnId: 'turn-1', delta: 'tick\n' })
      h.frame('item/agentMessage/delta', { turnId: 'sibling-turn', delta: 'hello' }, 'thread-2')
    }
    expect(h.interrupts()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(h.interrupts()).toHaveLength(1)
    expect(h.interrupts()[0]?.[1]).toEqual({ threadId: THREAD_ID, turnId: 'turn-2' })
  })

  it('suspends with zero timers during tools, hooks, prompts, and provider-side serverRequest/resolved', async () => {
    const h = createHarness()
    h.start()
    h.frame('item/started', { turnId: TURN_ID, item: { id: 'cmd-1', type: 'commandExecution' } })
    h.frame('item/started', { turnId: TURN_ID, item: { id: 'mcp-1', type: 'mcpToolCall' } })
    h.frame('hook/started', { turnId: TURN_ID, run: { id: 'hook-a' } })
    h.frame('hook/started', { turnId: TURN_ID, run: { id: 'hook-b' } })
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(30 * MINUTE)
    expect(h.interrupts()).toHaveLength(0)

    h.frame('item/completed', { turnId: TURN_ID, item: { id: 'cmd-1', type: 'commandExecution' } })
    h.frame('item/completed', { turnId: TURN_ID, item: { id: 'mcp-1', type: 'mcpToolCall' } })
    h.frame('hook/completed', { turnId: TURN_ID, run: { id: 'hook-a' } })
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(25 * MINUTE)
    expect(h.interrupts()).toHaveLength(0)

    // Register approval before releasing hook-b so the turn remains held.
    h.prompts.register({
      id: 42,
      method: CODEX_COMMAND_APPROVAL_METHOD,
      params: { threadId: THREAD_ID, turnId: TURN_ID, itemId: 'approval-42' }
    })
    h.watch.syncHolds()
    h.frame('hook/completed', { turnId: TURN_ID, run: { id: 'hook-b' } })
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(40 * MINUTE)
    expect(h.interrupts()).toHaveLength(0)

    // Provider resolves request 42 server-side without a local answer: removes hold and re-arms.
    h.frame('serverRequest/resolved', { requestId: 42 })
    expect(h.prompts.sizes.prompts).toBe(0)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS - 1_000)
    expect(h.interrupts()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.interrupts()).toHaveLength(1)
  })

  it('produces zero timer wakeups for 100 and 1,000 held turns over a simulated hour, then re-arms on release', async () => {
    for (const population of [100, 1_000]) {
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
      const watches: ReturnType<typeof createHarness>[] = []
      for (let i = 0; i < population; i += 1) {
        const h = createHarness()
        h.start()
        h.prompts.register({
          id: i + 1,
          method: CODEX_USER_INPUT_METHOD,
          params: {
            threadId: THREAD_ID,
            turnId: TURN_ID,
            itemId: `ask-${i}`,
            questions: [{ id: 'q1' }, { id: 'q2' }]
          }
        })
        h.watch.syncHolds()
        watches.push(h)
      }
      expect(vi.getTimerCount()).toBe(0)
      const callsBefore = setTimeoutSpy.mock.calls.length
      await vi.advanceTimersByTimeAsync(60 * MINUTE)
      expect(setTimeoutSpy.mock.calls.length).toBe(callsBefore)
      expect(vi.getTimerCount()).toBe(0)

      // Partial answer on watch[0] keeps it held with zero timers; final answer re-arms it.
      const first = watches[0]!
      const claim1 = first.prompts.claim('ask-0')!
      answerCodexPrompt(first.prompts, { respond: vi.fn() }, claim1, {
        kind: 'answer',
        questionId: 'q1',
        answer: 'yes'
      })
      first.watch.observeAnswer()
      expect(vi.getTimerCount()).toBe(0)

      const claim2 = first.prompts.claim('ask-0')!
      answerCodexPrompt(first.prompts, { respond: vi.fn() }, claim2, {
        kind: 'answer',
        questionId: 'q2',
        answer: 'no'
      })
      first.watch.observeAnswer()
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
      expect(first.interrupts()).toHaveLength(1)

      for (const h of watches) {
        h.watch.dispose()
      }
      expect(vi.getTimerCount()).toBe(0)
      setTimeoutSpy.mockRestore()
    }
  })

  it('holds reattached tools and working subagents, then re-arms on release', async () => {
    const h = createHarness()
    h.activeTurnIds.add(TURN_ID)
    h.watch.seedRunningTurn(TURN_ID, ['mcp-restored'])
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(3 * CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.interrupts()).toHaveLength(0)

    h.subagents.register('child-thread-1', 'worker', THREAD_ID)
    h.subagents.observeTurn('child-thread-1', 'child-turn-1', 'working')
    h.frame('item/completed', {
      turnId: TURN_ID,
      item: { id: 'mcp-restored', type: 'mcpToolCall' }
    })
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(2 * CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.interrupts()).toHaveLength(0)

    h.frame(
      'turn/completed',
      { turn: { id: 'child-turn-1', status: 'completed' } },
      'child-thread-1'
    )
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.interrupts()).toHaveLength(1)
  })

  it('leaves explicit Stop in control, keeps steer-hold until authoritative end, and re-arms after refused Stop', async () => {
    const h = createHarness({ interrupt: 'never-answers' })
    h.start()
    h.steer('steer-1')
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.interrupts()).toHaveLength(1)
    expect(h.watch.holdsSteers()).toBe(true)

    h.watch.noteExplicitStop(TURN_ID)
    await vi.advanceTimersByTimeAsync(
      CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS + CODEX_SILENT_TURN_CONFIRM_MS
    )
    expect(h.onDispatchSettledLate).not.toHaveBeenCalled()
    expect(h.watch.holdsSteers()).toBe(true)
    expect(h.watch.wasStalledTurn(TURN_ID)).toBe(false)
    expect(h.forceCloseUnexpected).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.interrupts()).toHaveLength(2)

    h.complete(TURN_ID, 'interrupted')
    expect(h.watch.holdsSteers()).toBe(false)
  })

  it('treats a confirmed named-turn interrupt reply as proof without escalating or closing', async () => {
    const h = createHarness({ interrupt: 'confirms-without-event', shared: false })
    h.start()
    await vi.advanceTimersByTimeAsync(
      CODEX_SILENT_TURN_BUDGET_MS +
        CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS +
        CODEX_SILENT_TURN_CONFIRM_MS
    )
    expect(h.interrupts()).toHaveLength(1)
    expect(h.forceCloseUnexpected).not.toHaveBeenCalled()
    expect(h.watch.holdsSteers()).toBe(true)

    h.complete(TURN_ID, 'interrupted')
    expect(h.watch.holdsSteers()).toBe(false)
  })

  it('holds dispatchCodexTurn until the steer gate clears instead of falling through to turn/start', async () => {
    const h = createHarness({ interrupt: 'never-answers', shared: true })
    h.start()
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.watch.holdsSteers()).toBe(true)

    const sendReq = vi.fn(() => Promise.resolve({ turn: { id: 'turn-2' } }))
    const host = {
      ...h.session,
      connection: { request: sendReq },
      silentTurnWatch: h.watch
    }
    const controller = new AbortController()
    const aborted = dispatchCodexTurn(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host provides required turn-start fields.
      host as unknown as CodexTurnHost,
      {
        sessionId: SESSION_ID,
        clientMessageId: 'aborted-send',
        signal: controller.signal,
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'cancel me' }]
        } as CodexTurnInput['body']
      },
      undefined
    )
    await Promise.resolve()
    expect(sendReq).not.toHaveBeenCalled()
    controller.abort()
    await expect(aborted).rejects.toThrow(/not admitted/i)

    const queued = dispatchCodexTurn(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host provides required turn-start fields.
      host as unknown as CodexTurnHost,
      {
        sessionId: SESSION_ID,
        clientMessageId: 'queued-send',
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'after recovery' }]
        } as CodexTurnInput['body']
      },
      undefined
    )
    await Promise.resolve()
    expect(sendReq).not.toHaveBeenCalled()

    h.complete(TURN_ID, 'interrupted')
    await queued
    expect(sendReq).toHaveBeenCalledWith(
      'turn/start',
      expect.objectContaining({ threadId: THREAD_ID }),
      expect.anything()
    )
  })

  it('retains correlation without fabricating end, keeps sends queued via steering gate, and settles on late completion or bindTurn', async () => {
    const h = createHarness({ interrupt: 'never-answers', shared: true })
    h.start()
    h.steer('steer-1', TURN_ID, 'ambiguous steer')
    await vi.advanceTimersByTimeAsync(
      CODEX_SILENT_TURN_BUDGET_MS +
        CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS +
        CODEX_SILENT_TURN_CONFIRM_MS
    )
    // Shared server quarantined; no fabricated end or echo settlement before proof.
    expect(h.quarantine).toHaveBeenCalledTimes(1)
    expect(h.activeTurnIds.has(TURN_ID)).toBe(true)
    expect(h.onDispatchSettledLate).not.toHaveBeenCalled()
    expect(h.dispatchEchoes.size).toBe(1)

    // New sends remain queued (steering gate blocks steering into stalled turn, never refuses unwritten).
    const steeringInputs = readCodexMessageSteeringInputs(h.session, {
      fence: h.session.fence,
      acquisitionGeneration: h.session.acquisitionGeneration
    })
    expect(steeringInputs).toEqual({ kind: 'codex-no-steer' })
    expect(structuredMessageSteeringOptionsDiffer(steeringInputs, undefined)).toBe(true)

    // Late userMessage receipt without clientId still correlates because endTurn was never fabricated.
    const matched = readCodexDispatchEcho(
      {
        id: 'u1',
        type: 'userMessage',
        content: [{ type: 'text', text: 'ambiguous steer' }]
      },
      { provider: 'codex', threadId: THREAD_ID, turnId: TURN_ID, ordinal: 1 },
      h.dispatchEchoes
    )
    expect(matched?.clientMessageId).toBe('steer-1')
    h.dispatchEchoes.settle('steer-1')

    // Late provider completion clears quarantine and restores steering.
    h.complete(TURN_ID, 'interrupted')
    expect(h.clearQuarantine).toHaveBeenCalledTimes(1)
    expect(h.watch.holdsSteers()).toBe(false)
    expect(h.onDispatchSettledLate).not.toHaveBeenCalled()

    // In-flight steer whose reply arrives AFTER turn/completed settles via bindTurn's returned end.
    const lateSteerReply = new Promise<{ turn: { id: string } }>((resolve) =>
      setTimeout(() => resolve({ turn: { id: TURN_ID } }), 50)
    )
    const lateHost = {
      ...h.session,
      activeTurnIds: new Set<string>([TURN_ID]),
      abortedTurnIds: new Set<string>(),
      connection: {
        request: vi.fn((method: string) =>
          method === 'turn/steer' ? lateSteerReply : Promise.resolve({})
        )
      },
      silentTurnWatch: {
        blocksSteer: () => false,
        wasStalledTurn: (id: string) => h.watch.wasStalledTurn(id)
      }
    }
    const dispatched = dispatchCodexTurn(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host provides required turn-start fields.
      lateHost as unknown as CodexTurnHost,
      {
        sessionId: SESSION_ID,
        clientMessageId: 'late-steer',
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'in-flight' }]
        } as CodexTurnInput['body']
      },
      undefined
    )
    await vi.advanceTimersByTimeAsync(50)
    await expect(dispatched).resolves.toEqual({
      state: 'unknown',
      reason: AGENT_SESSION_STALLED_TURN_SEND_REASON
    })
  })

  it('escalates own-server unconfirmed interrupts only when protected tools, prompts, commands, and unknown children clear', async () => {
    // Clean own server: closes via existing forceCloseUnexpected.
    const clean = createHarness({ interrupt: 'never-answers', shared: false })
    clean.start()
    await vi.advanceTimersByTimeAsync(
      CODEX_SILENT_TURN_BUDGET_MS +
        CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS +
        CODEX_SILENT_TURN_CONFIRM_MS
    )
    expect(clean.forceCloseUnexpected).toHaveBeenCalledTimes(1)

    // Own server with an open prompt registered mid-interrupt: preserves until serverRequest/resolved.
    const prompted = createHarness({ interrupt: 'never-answers', shared: false })
    prompted.start()
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    prompted.prompts.register({
      id: 88,
      method: CODEX_COMMAND_APPROVAL_METHOD,
      params: { threadId: THREAD_ID, turnId: TURN_ID, itemId: 'late-prompt' }
    })
    await vi.advanceTimersByTimeAsync(
      CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS + CODEX_SILENT_TURN_CONFIRM_MS
    )
    expect(prompted.forceCloseUnexpected).not.toHaveBeenCalled()
    prompted.frame('serverRequest/resolved', { requestId: 88 })
    expect(prompted.forceCloseUnexpected).toHaveBeenCalledTimes(1)

    // Own server with an unknown child worker (registered, execution null): protected until settled.
    const unknownChild = createHarness({ interrupt: 'never-answers', shared: false })
    unknownChild.subagents.register('child-unknown', 'helper', THREAD_ID)
    unknownChild.start()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(2 * CODEX_SILENT_TURN_BUDGET_MS)
    expect(unknownChild.interrupts()).toHaveLength(0)

    // Own server with unproven reattached kept state: never killed automatically.
    const unproven = createHarness({
      interrupt: 'never-answers',
      shared: false,
      keptStateUnproven: true
    })
    unproven.start()
    await vi.advanceTimersByTimeAsync(
      CODEX_SILENT_TURN_BUDGET_MS +
        CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS +
        CODEX_SILENT_TURN_CONFIRM_MS
    )
    expect(unproven.forceCloseUnexpected).not.toHaveBeenCalled()
  })

  it('does nothing for a superseded session and clears timers on teardown', async () => {
    const stale = createHarness()
    stale.start()
    stale.setCurrent(false)
    await vi.advanceTimersByTimeAsync(2 * CODEX_SILENT_TURN_BUDGET_MS)
    expect(stale.interrupts()).toHaveLength(0)

    const h = createHarness()
    h.start()
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS / 2)
    h.watch.dispose()
    await vi.advanceTimersByTimeAsync(2 * CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.interrupts()).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('releases canceled steer-gate waiters immediately across 100 and 1,000 aborts while resuming surviving sends', async () => {
    let closed = true
    const gate = createCodexSteerGateWaiters(() => closed)
    for (const count of [100, 1_000]) {
      const pending: Promise<void>[] = []
      for (let i = 0; i < count; i += 1) {
        const ac = new AbortController()
        pending.push(gate.wait(ac.signal).catch(() => {}))
        ac.abort(new Error(`cancel-${i}`))
      }
      await Promise.all(pending)
      expect(gate.size()).toBe(0)
    }
    const survivorAc = new AbortController()
    let resumed = false
    const survivor = gate.wait(survivorAc.signal).then(() => {
      resumed = true
    })
    expect(gate.size()).toBe(1)
    closed = false
    gate.flush()
    await survivor
    expect(resumed).toBe(true)
    expect(gate.size()).toBe(0)
  })

  it('rechecks stalled-turn steer and turn/start gates inside the final enqueue boundary', async () => {
    // 1) Steer path: recovery starts while async admission is awaiting.
    const hSteer = createHarness({ interrupt: 'never-answers' })
    hSteer.start()
    const sentSteer: string[] = []
    let releaseSteerAdmit: (() => void) | null = null
    const steerHost = {
      ...hSteer.session,
      connection: {
        request: vi.fn((method: string) => {
          sentSteer.push(method)
          return Promise.resolve({ turn: { id: 'turn-after-steer' } })
        })
      },
      silentTurnWatch: hSteer.watch
    }
    const steerSend = dispatchCodexTurn(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host provides required turn-start fields.
      steerHost as unknown as CodexTurnHost,
      {
        sessionId: SESSION_ID,
        clientMessageId: 'msg-steer-race',
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'race steer' }]
        } as CodexTurnInput['body'],
        admitFreshInput: async (enqueue, _signal, kind) => {
          if (kind === 'steer') {
            await new Promise<void>((resolve) => {
              releaseSteerAdmit = resolve
            })
          }
          return enqueue('ask', false)
        }
      },
      undefined
    )
    await Promise.resolve()
    // Expire silence recovery while steer admission is suspended.
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(hSteer.watch.holdsSteers()).toBe(true)
    releaseSteerAdmit!()
    await Promise.resolve()
    await Promise.resolve()
    expect(sentSteer).toEqual([])
    // Authoritative completion clears the gate and delivers once via turn/start.
    hSteer.complete(TURN_ID, 'interrupted')
    await expect(steerSend).resolves.toMatchObject({ state: 'admitted' })
    expect(sentSteer).toEqual(['turn/start'])

    // 2) Fresh turn/start path: recovery starts while async fresh admission is awaiting.
    const hFresh = createHarness({ interrupt: 'never-answers' })
    const sentFresh: string[] = []
    let freshAdmitCalls = 0
    let releaseFreshAdmit: (() => void) | null = null
    const freshHost = {
      ...hFresh.session,
      connection: {
        request: vi.fn((method: string) => {
          sentFresh.push(method)
          return Promise.resolve({ turn: { id: 'turn-after-fresh' } })
        })
      },
      silentTurnWatch: hFresh.watch
    }
    const freshSend = dispatchCodexTurn(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host provides required turn-start fields.
      freshHost as unknown as CodexTurnHost,
      {
        sessionId: SESSION_ID,
        clientMessageId: 'msg-fresh-race',
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'race fresh' }]
        } as CodexTurnInput['body'],
        admitFreshInput: async (enqueue) => {
          freshAdmitCalls += 1
          if (freshAdmitCalls === 1) {
            await new Promise<void>((resolve) => {
              releaseFreshAdmit = resolve
            })
          }
          return enqueue('ask', false)
        }
      },
      undefined
    )
    await Promise.resolve()
    hFresh.start()
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(hFresh.watch.holdsSteers()).toBe(true)
    releaseFreshAdmit!()
    await Promise.resolve()
    await Promise.resolve()
    expect(sentFresh).toEqual([])
    hFresh.complete(TURN_ID, 'interrupted')
    await expect(freshSend).resolves.toMatchObject({ state: 'admitted' })
    expect(sentFresh).toEqual(['turn/start'])
  })

  it('rearms the watch when a foreground command or unknown child completes without visible projection change', async () => {
    // 1) Foreground command completion: observe() returns false, hasProtectedWork transitions true -> false.
    const fg = createHarness()
    fg.start()
    const fgStart = {
      sessionId: SESSION_ID,
      threadId: THREAD_ID,
      method: 'item/started',
      params: {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        item: { id: 'fg-cmd', type: 'commandExecution', status: 'inProgress', command: 'sleep 1' }
      }
    }
    const hadBeforeStart = fg.backgroundTasks.hasProtectedWork()
    fg.watch.observeNotification(fgStart.threadId, fgStart.method, fgStart.params)
    const projStart = fg.backgroundTasks.observe(fgStart)
    if (projStart || fg.backgroundTasks.hasProtectedWork() !== hadBeforeStart) {
      syncCodexSilentTurnRecoveryState(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test session provides watch and connection.
        { ...fg.session, silentTurnWatch: fg.watch } as never
      )
    }
    expect(projStart).toBe(false)
    expect(fg.backgroundTasks.hasProtectedWork()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)

    const fgEnd = {
      sessionId: SESSION_ID,
      threadId: THREAD_ID,
      method: 'item/completed',
      params: {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        item: { id: 'fg-cmd', type: 'commandExecution', status: 'completed', command: 'sleep 1' }
      }
    }
    const hadBeforeEnd = fg.backgroundTasks.hasProtectedWork()
    fg.watch.observeNotification(fgEnd.threadId, fgEnd.method, fgEnd.params)
    const projEnd = fg.backgroundTasks.observe(fgEnd)
    expect(projEnd).toBe(false)
    expect(fg.backgroundTasks.hasProtectedWork()).toBe(false)
    if (projEnd || fg.backgroundTasks.hasProtectedWork() !== hadBeforeEnd) {
      syncCodexSilentTurnRecoveryState(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test session provides watch and connection.
        { ...fg.session, silentTurnWatch: fg.watch } as never
      )
    }
    // Watch must be rearmed immediately without waiting for another assistant frame.
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(fg.interrupts()).toHaveLength(1)

    // 2) Unknown child going directly unknown -> completed: observe() returns false, hasProtectedWork transitions true -> false.
    const child = createHarness()
    child.subagents.register('child-unknown-2', 'helper', THREAD_ID)
    child.start()
    expect(child.backgroundTasks.hasProtectedWork()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    const hadChildBefore = child.backgroundTasks.hasProtectedWork()
    const childDone = {
      sessionId: SESSION_ID,
      threadId: 'child-unknown-2',
      method: 'turn/completed',
      params: { threadId: 'child-unknown-2', turn: { id: 'child-turn-1', status: 'completed' } }
    }
    const projChild = child.backgroundTasks.observe(childDone)
    expect(projChild).toBe(false)
    expect(child.backgroundTasks.hasProtectedWork()).toBe(false)
    if (projChild || child.backgroundTasks.hasProtectedWork() !== hadChildBefore) {
      syncCodexSilentTurnRecoveryState(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test session provides watch and connection.
        { ...child.session, silentTurnWatch: child.watch } as never
      )
    }
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(child.interrupts()).toHaveLength(1)

    // 3) Announced child closed before starting any turn clears protection and rearms the watch.
    const neverStarted = createHarness()
    neverStarted.subagents.register('child-closed-unstarted', 'helper', THREAD_ID)
    neverStarted.start()
    expect(neverStarted.backgroundTasks.hasProtectedWork()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    const hadBeforeClose = neverStarted.backgroundTasks.hasProtectedWork()
    const closedEvent = {
      sessionId: SESSION_ID,
      threadId: 'child-closed-unstarted',
      method: 'thread/closed',
      params: { threadId: 'child-closed-unstarted' }
    }
    const projClosed = neverStarted.backgroundTasks.observe(closedEvent)
    expect(projClosed).toBe(false)
    expect(neverStarted.backgroundTasks.hasProtectedWork()).toBe(false)
    if (projClosed || neverStarted.backgroundTasks.hasProtectedWork() !== hadBeforeClose) {
      syncCodexSilentTurnRecoveryState(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test session provides watch and connection.
        { ...neverStarted.session, silentTurnWatch: neverStarted.watch } as never
      )
    }
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(neverStarted.interrupts()).toHaveLength(1)
  })
})

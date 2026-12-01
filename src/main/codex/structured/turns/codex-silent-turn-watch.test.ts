import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { AGENT_SESSION_STALLED_TURN_SEND_REASON } from '../../../../shared/agent-session/delivery/agent-session-stalled-turn-send'
import { CodexPromptRegistry, CODEX_USER_INPUT_METHOD } from '../prompts/codex-prompt-registry'
import { answerCodexPrompt } from '../prompts/codex-structured-prompt-replies'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import { settleCodexSendsInEndedTurn } from './codex-structured-turn-end-settlement'
import { dispatchCodexTurn } from './codex-structured-turn-start'
import type { CodexTurnHost, CodexTurnInput } from './codex-structured-turn-contract'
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

/** Real echo, open-wait and prompt bookkeeping; only the Codex connection is scripted. */
function createHarness(options?: { interrupt?: 'confirms' | 'never-answers' | 'refused' }) {
  const mode = options?.interrupt ?? 'confirms'
  const onDispatchSettledLate = vi.fn()
  const dispatchEchoes = createCodexDispatchEchoes()
  const turnOpenWaits = createCodexTurnOpenWaits()
  const prompts = new CodexPromptRegistry()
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
        // The transport gives up at the request's own deadline.
        return new Promise((_, reject) =>
          setTimeout(() => reject(new Error('timed out')), requestOptions?.timeoutMs)
        )
      }
      if (mode === 'refused') {
        return Promise.reject(new Error('interrupt transport failed'))
      }
      queueMicrotask(() => complete(String(params?.turnId), 'interrupted'))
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
    connection: { request, respond: vi.fn() }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch and turn-end settlement read only these session fields.
  const session = rawSession as unknown as CodexSession
  const watch = createCodexSilentTurnWatch({
    sessionId: SESSION_ID,
    session: () => session,
    isCurrent: () => current,
    onStrandedSends: (ids) => {
      for (const clientMessageId of ids) {
        onDispatchSettledLate({
          sessionId: SESSION_ID,
          clientMessageId,
          state: 'unknown',
          reason: AGENT_SESSION_STALLED_TURN_SEND_REASON
        })
      }
    }
  })
  session.silentTurnWatch = watch

  // Mirrors the adapter: turn bookkeeping, then the watch, then send settlement.
  const frame = (method: string, params: Record<string, unknown>): void => {
    const turnId = readCodexTurnId(params)
    if (turnId && method === 'turn/started') {
      activeTurnIds.add(turnId)
      dispatchEchoes.opened(THREAD_ID, turnId)
    }
    if (turnId && method === 'turn/completed') {
      activeTurnIds.delete(turnId)
      abortedTurnIds.delete(turnId)
    }
    turnOpenWaits.observe(THREAD_ID, method, { threadId: THREAD_ID, ...params })
    watch.observeNotification(THREAD_ID, method, { threadId: THREAD_ID, ...params })
    settleCodexSendsInEndedTurn(
      session,
      { sessionId: SESSION_ID, method, params: { threadId: THREAD_ID, ...params } },
      onDispatchSettledLate
    )
  }
  function complete(turnId = TURN_ID, status = 'interrupted'): void {
    frame('turn/completed', { turn: { id: turnId, status } })
  }
  const start = (turnId = TURN_ID): void => frame('turn/started', { turn: { id: turnId } })
  const steer = (clientMessageId: string, turnId = TURN_ID): void => {
    dispatchEchoes.arm(clientMessageId, Date.now())
    dispatchEchoes.bindTurn(clientMessageId, THREAD_ID, turnId, 'steer')
  }
  const interrupts = () => request.mock.calls.filter(([method]) => method === 'turn/interrupt')

  return {
    watch,
    request,
    prompts,
    activeTurnIds,
    onDispatchSettledLate,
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
  it('interrupts a keepalive-only turn at the budget; non-progress frames never extend it', async () => {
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
        { timeoutMs: CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS, exemptFromHangWatch: true }
      ]
    ])
    expect(h.activeTurnIds.has(TURN_ID)).toBe(false)
  })

  it('counts the budget from the last genuine activity', async () => {
    const h = createHarness()
    h.start()
    for (let i = 0; i < 4; i += 1) {
      await vi.advanceTimersByTimeAsync(4 * MINUTE)
      h.frame('item/agentMessage/delta', { turnId: TURN_ID, delta: 'progress' })
    }
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS - 1_000)
    expect(h.interrupts()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.interrupts()).toHaveLength(1)
  })

  it('never interrupts while tools, concurrent hooks, or a partly answered request are open', async () => {
    const h = createHarness()
    h.start()
    h.frame('item/started', { turnId: TURN_ID, item: { id: 'cmd-1', type: 'commandExecution' } })
    h.frame('item/started', { turnId: TURN_ID, item: { id: 'mcp-1', type: 'mcpToolCall' } })
    h.frame('hook/started', { turnId: TURN_ID, run: { id: 'hook-a' } })
    h.frame('hook/started', { turnId: TURN_ID, run: { id: 'hook-b' } })
    await vi.advanceTimersByTimeAsync(30 * MINUTE)
    h.frame('item/completed', { turnId: TURN_ID, item: { id: 'cmd-1', type: 'commandExecution' } })
    h.frame('item/completed', { turnId: TURN_ID, item: { id: 'mcp-1', type: 'mcpToolCall' } })
    h.frame('hook/completed', { turnId: TURN_ID, run: { id: 'hook-a' } })
    // Hook B still runs silently.
    await vi.advanceTimersByTimeAsync(25 * MINUTE)
    expect(h.interrupts()).toHaveLength(0)
    h.frame('hook/completed', { turnId: TURN_ID, run: { id: 'hook-b' } })

    // One request asks two questions; answering the first leaves it waiting on the person.
    h.prompts.register({
      id: 7,
      method: CODEX_USER_INPUT_METHOD,
      params: {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        itemId: 'ask-1',
        questions: [{ id: 'q1' }, { id: 'q2' }]
      }
    })
    const claim = h.prompts.claim('ask-1')
    expect(claim).not.toBeNull()
    answerCodexPrompt(h.prompts, { respond: vi.fn() }, claim!, {
      kind: 'answer',
      questionId: 'q1',
      answer: 'yes'
    })
    h.watch.observeAnswer()
    await vi.advanceTimersByTimeAsync(40 * MINUTE)
    expect(h.interrupts()).toHaveLength(0)

    const second = h.prompts.claim('ask-1')!
    answerCodexPrompt(h.prompts, { respond: vi.fn() }, second, {
      kind: 'answer',
      questionId: 'q2',
      answer: 'no'
    })
    h.watch.observeAnswer()
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.interrupts()).toHaveLength(1)
  })

  it('holds a reattached turn for every running tool its snapshot shows', async () => {
    const h = createHarness()
    h.activeTurnIds.add(TURN_ID)
    h.watch.seedRunningTurn(TURN_ID, ['mcp-restored'])
    await vi.advanceTimersByTimeAsync(3 * CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.interrupts()).toHaveLength(0)
    h.frame('item/completed', {
      turnId: TURN_ID,
      item: { id: 'mcp-restored', type: 'mcpToolCall' }
    })
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.interrupts()).toHaveLength(1)
  })

  it('leaves an explicit Stop its own outcome, and a refused Stop a fresh budget', async () => {
    const h = createHarness({ interrupt: 'never-answers' })
    h.start()
    h.steer('steer-1')
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.interrupts()).toHaveLength(1)
    // The person presses Stop while the automatic interrupt is still unanswered.
    h.watch.noteExplicitStop(TURN_ID)
    await vi.advanceTimersByTimeAsync(
      CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS + CODEX_SILENT_TURN_CONFIRM_MS
    )
    expect(h.onDispatchSettledLate).not.toHaveBeenCalled()
    expect(h.watch.refusesSends()).toBe(false)
    expect(h.watch.takeStalledTurn(TURN_ID)).toBe(false)
    // That Stop did not end the turn, so the watch counts again from it.
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.interrupts()).toHaveLength(2)
  })

  it('settles sends held by a confirmed stalled turn once, as unknown, and admits a fresh turn', async () => {
    const h = createHarness()
    h.start()
    h.steer('steer-1')
    h.steer('steer-2')
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.onDispatchSettledLate.mock.calls.map(([call]) => call)).toEqual(
      ['steer-1', 'steer-2'].map((clientMessageId) => ({
        sessionId: SESSION_ID,
        clientMessageId,
        state: 'unknown',
        reason: AGENT_SESSION_STALLED_TURN_SEND_REASON
      }))
    )
    h.complete(TURN_ID, 'interrupted')
    expect(h.onDispatchSettledLate).toHaveBeenCalledTimes(2)
    expect(h.watch.refusesSends()).toBe(false)

    h.start('turn-2')
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(h.interrupts().at(-1)?.[1]).toEqual({ threadId: THREAD_ID, turnId: 'turn-2' })
  })

  it('keeps a turn Codex never confirms open, refuses new sends, and resumes when Codex ends it', async () => {
    for (const mode of ['never-answers', 'refused'] as const) {
      const h = createHarness({ interrupt: mode })
      h.start()
      h.steer('steer-1')
      await vi.advanceTimersByTimeAsync(
        CODEX_SILENT_TURN_BUDGET_MS +
          CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS +
          CODEX_SILENT_TURN_CONFIRM_MS
      )
      // Nothing ends the turn on Codex's behalf, so whatever Codex runs next stays visible.
      expect(h.activeTurnIds.has(TURN_ID)).toBe(true)
      expect(h.watch.refusesSends()).toBe(true)
      expect(h.onDispatchSettledLate).toHaveBeenCalledTimes(1)
      expect(h.onDispatchSettledLate).toHaveBeenCalledWith({
        sessionId: SESSION_ID,
        clientMessageId: 'steer-1',
        state: 'unknown',
        reason: AGENT_SESSION_STALLED_TURN_SEND_REASON
      })
      // No second interrupt while it waits on Codex.
      await vi.advanceTimersByTimeAsync(3 * CODEX_SILENT_TURN_BUDGET_MS)
      expect(h.interrupts()).toHaveLength(1)

      // Codex recovers and ends the turn itself: frames flow, nothing settles twice.
      h.frame('item/agentMessage/delta', { turnId: TURN_ID, delta: 'late' })
      h.complete(TURN_ID, 'completed')
      expect(h.onDispatchSettledLate).toHaveBeenCalledTimes(1)
      expect(h.watch.refusesSends()).toBe(false)
      h.watch.dispose()
    }
  })

  it('refuses a send unwritten while the stalled turn waits on Codex', async () => {
    const h = createHarness({ interrupt: 'never-answers' })
    h.start()
    await vi.advanceTimersByTimeAsync(
      CODEX_SILENT_TURN_BUDGET_MS +
        CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS +
        CODEX_SILENT_TURN_CONFIRM_MS
    )
    const writes = h.request.mock.calls.length
    const host = {
      threadId: THREAD_ID,
      connection: { request: h.request },
      silentTurnWatch: h.watch
    }
    const outcome = await dispatchCodexTurn(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused send reads only the watch before returning.
      host as unknown as CodexTurnHost,
      {
        sessionId: SESSION_ID,
        clientMessageId: 'after-stall',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused send never reads its body.
        body: {} as CodexTurnInput['body']
      },
      undefined
    )
    expect(outcome).toMatchObject({ state: 'rejected', rejection: { kind: 'notDelivered' } })
    expect(h.request.mock.calls.length).toBe(writes)
    h.complete(TURN_ID, 'interrupted')
    expect(h.watch.refusesSends()).toBe(false)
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
})

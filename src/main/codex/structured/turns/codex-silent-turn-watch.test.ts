import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import { settleCodexSendsInEndedTurn } from './codex-structured-turn-end-settlement'
import {
  CODEX_SILENT_TURN_BUDGET_MS,
  CODEX_SILENT_TURN_CONFIRM_MS,
  CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS,
  CODEX_SILENT_TURN_UNCONFIRMED_STEER_REASON,
  createCodexSilentTurnWatch,
  type CodexSilentTurnWatch
} from './codex-silent-turn-watch'

const SESSION_ID = 'session-1'
const THREAD_ID = 'thread-1'
const TURN_ID = 'turn-1'

function createHarness(options?: {
  interruptImpl?: (
    method: string,
    params?: Record<string, unknown>,
    reqOptions?: { timeoutMs?: number | null }
  ) => Promise<unknown>
}) {
  const request = vi.fn(options?.interruptImpl ?? (async () => ({})))
  const endTurnLocally = vi.fn((_threadId: string, turnId: string, _message: string) =>
    completeTurn(turnId, 'failed')
  )
  const onDispatchSettledLate = vi.fn()
  const dispatchEchoes = createCodexDispatchEchoes()
  const turnOpenWaits = createCodexTurnOpenWaits()
  const activeTurnIds = new Set<string>()
  const abortedTurnIds = new Set<string>()
  let current = true

  const rawSession = {
    threadId: THREAD_ID,
    fence: 20,
    acquisitionGeneration: 'gen-1',
    ended: false,
    activeTurnIds,
    abortedTurnIds,
    dispatchEchoes,
    turnOpenWaits,
    connection: { request }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch and turn-end settlement read only these session fields in tests.
  const session = rawSession as unknown as CodexSession

  const watch: CodexSilentTurnWatch = createCodexSilentTurnWatch({
    sessionId: SESSION_ID,
    session: () => session,
    isCurrent: () => current,
    endTurnLocally
  })
  session.silentTurnWatch = watch

  const startTurn = (turnId = TURN_ID): void => {
    activeTurnIds.add(turnId)
    dispatchEchoes.opened(THREAD_ID, turnId)
    turnOpenWaits.observe(THREAD_ID, 'turn/started', { threadId: THREAD_ID, turn: { id: turnId } })
    watch.observeNotification(THREAD_ID, 'turn/started', {
      threadId: THREAD_ID,
      turn: { id: turnId }
    })
  }

  // Mirrors translateCodexNotification: fenced frames stop before any turn bookkeeping.
  function completeTurn(
    turnId = TURN_ID,
    status: 'completed' | 'interrupted' | 'failed' = 'interrupted'
  ): void {
    const params = { threadId: THREAD_ID, turn: { id: turnId, status } }
    if (!watch.admitsFrame(params)) {
      return
    }
    activeTurnIds.delete(turnId)
    abortedTurnIds.delete(turnId)
    turnOpenWaits.observe(THREAD_ID, 'turn/completed', params)
    watch.observeNotification(THREAD_ID, 'turn/completed', params)
    settleCodexSendsInEndedTurn(
      session,
      { sessionId: SESSION_ID, method: 'turn/completed', params },
      onDispatchSettledLate
    )
  }

  return {
    session,
    watch,
    request,
    endTurnLocally,
    onDispatchSettledLate,
    dispatchEchoes,
    activeTurnIds,
    abortedTurnIds,
    startTurn,
    completeTurn,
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
  it('interrupts a silent turn at budget even when keepalives, user echoes, or retries arrive', async () => {
    const h = createHarness({
      interruptImpl: async () => {
        queueMicrotask(() => h.completeTurn(TURN_ID, 'interrupted'))
        return {}
      }
    })
    h.startTurn()

    // Non-progress frames throughout the silence budget must not extend it.
    for (let elapsed = 0; elapsed < CODEX_SILENT_TURN_BUDGET_MS - 60_000; elapsed += 60_000) {
      await vi.advanceTimersByTimeAsync(60_000)
      h.watch.observeNotification(THREAD_ID, 'codex.keepalive', { threadId: THREAD_ID })
      h.watch.observeNotification(THREAD_ID, 'thread/status/changed', { threadId: THREAD_ID })
      h.watch.observeNotification(THREAD_ID, 'account/rateLimits/updated', { threadId: THREAD_ID })
      h.watch.observeNotification(THREAD_ID, 'item/completed', {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        item: { id: `user-${elapsed}`, type: 'userMessage' }
      })
      h.watch.observeNotification(THREAD_ID, 'error', {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        willRetry: true,
        error: { message: 'reconnecting' }
      })
    }

    expect(h.request).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(60_000)

    expect(h.request).toHaveBeenCalledTimes(1)
    expect(h.request).toHaveBeenCalledWith(
      'turn/interrupt',
      { threadId: THREAD_ID, turnId: TURN_ID },
      { timeoutMs: CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS }
    )
    expect(h.endTurnLocally).not.toHaveBeenCalled()
    h.watch.dispose()
  })

  it('resets the silence budget on genuine non-keepalive turn activity', async () => {
    const h = createHarness()
    h.startTurn()

    // Stream deltas every 4 minutes for 16 minutes (> 10m budget): never interrupted.
    for (let i = 0; i < 4; i += 1) {
      await vi.advanceTimersByTimeAsync(4 * 60 * 1000)
      h.watch.observeNotification(THREAD_ID, 'item/agentMessage/delta', {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        delta: 'progress'
      })
    }
    expect(h.request).not.toHaveBeenCalled()

    // Now go silent for just under the budget: still alive.
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS - 1_000)
    expect(h.request).not.toHaveBeenCalled()

    // Crossing the full silence budget after the last genuine frame triggers interrupt.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.request).toHaveBeenCalledTimes(1)
    h.watch.dispose()
  })

  it('pauses silence counting across legitimate long-running tools and pending prompts', async () => {
    const h = createHarness()
    h.startTurn()

    // Start two overlapping tools.
    h.watch.observeNotification(THREAD_ID, 'item/started', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { id: 'cmd-1', type: 'commandExecution' }
    })
    h.watch.observeNotification(THREAD_ID, 'item/started', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { id: 'mcp-1', type: 'mcpToolCall' }
    })

    // 30 minutes of complete silence while tools run: never interrupted.
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)
    expect(h.request).not.toHaveBeenCalled()

    // First tool finishes; second is still running -> still paused.
    h.watch.observeNotification(THREAD_ID, 'item/completed', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { id: 'cmd-1', type: 'commandExecution' }
    })
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000)
    expect(h.request).not.toHaveBeenCalled()

    // Second tool finishes -> silence budget re-arms.
    h.watch.observeNotification(THREAD_ID, 'item/completed', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { id: 'mcp-1', type: 'mcpToolCall' }
    })

    // Halfway through the re-armed budget, a user approval prompt arrives -> pauses again.
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS / 2)
    h.watch.observePrompt(THREAD_ID, 'approval-1', { threadId: THREAD_ID, turnId: TURN_ID })
    await vi.advanceTimersByTimeAsync(20 * 60 * 1000)
    expect(h.request).not.toHaveBeenCalled()

    // User answers the prompt -> fresh silence budget arms.
    h.watch.observePromptResolved('approval-1')
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS - 1_000)
    expect(h.request).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.request).toHaveBeenCalledTimes(1)
    h.watch.dispose()
  })

  it('preserves explicit Stop without racing or overriding its outcome', async () => {
    const h = createHarness()
    h.startTurn()

    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS / 2)
    h.watch.noteExplicitStop(TURN_ID)

    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS * 2)
    expect(h.request).not.toHaveBeenCalled()
    expect(h.endTurnLocally).not.toHaveBeenCalled()
    expect(h.watch.takeStalledTurn(TURN_ID)).toBe(false)
    h.watch.dispose()
  })

  it('skips fenced close on late completion and ignores stale fences', async () => {
    // Case 1: turn/completed arrives during the confirmation wait -> no local end.
    const h1 = createHarness()
    h1.startTurn()

    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(h1.request).toHaveBeenCalledTimes(1)
    expect(h1.abortedTurnIds.has(TURN_ID)).toBe(true)

    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_CONFIRM_MS / 2)
    h1.completeTurn(TURN_ID, 'interrupted')
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_CONFIRM_MS)
    expect(h1.endTurnLocally).not.toHaveBeenCalled()
    h1.watch.dispose()

    // Case 2: turn/interrupt fails and turn never completes -> the turn ends locally, fenced.
    const h2 = createHarness({
      interruptImpl: async () => {
        throw new Error('interrupt timed out')
      }
    })
    h2.startTurn()
    h2.dispatchEchoes.arm('steer-1', 1)
    h2.dispatchEchoes.bindTurn('steer-1', THREAD_ID, TURN_ID, 'steer')

    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(h2.request).toHaveBeenCalledTimes(1)
    expect(h2.endTurnLocally).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_CONFIRM_MS)
    expect(h2.endTurnLocally).toHaveBeenCalledTimes(1)
    expect(h2.endTurnLocally).toHaveBeenCalledWith(THREAD_ID, TURN_ID, expect.any(String))
    expect(h2.activeTurnIds.has(TURN_ID)).toBe(false)
    expect(h2.onDispatchSettledLate).toHaveBeenCalledTimes(1)
    expect(h2.onDispatchSettledLate).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      clientMessageId: 'steer-1',
      state: 'unknown',
      reason: CODEX_SILENT_TURN_UNCONFIRMED_STEER_REASON
    })
    // Codex's late end and output for the ended turn are fenced; other turns are not.
    expect(h2.watch.admitsFrame({ threadId: THREAD_ID, turnId: TURN_ID })).toBe(false)
    expect(h2.watch.admitsFrame({ threadId: THREAD_ID, turnId: 'turn-2' })).toBe(true)
    expect(h2.watch.admitsFrame({ threadId: THREAD_ID })).toBe(true)
    h2.completeTurn(TURN_ID, 'interrupted')
    expect(h2.onDispatchSettledLate).toHaveBeenCalledTimes(1)
    // A fresh turn is admitted and watched on its own budget.
    h2.startTurn('turn-2')
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
    expect(h2.request).toHaveBeenCalledTimes(2)
    expect(h2.request).toHaveBeenLastCalledWith(
      'turn/interrupt',
      { threadId: THREAD_ID, turnId: 'turn-2' },
      { timeoutMs: CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS }
    )
    h2.watch.dispose()

    // Case 3: session superseded / fence moved before timer fires -> no interrupt or close.
    const h3 = createHarness()
    h3.startTurn()
    h3.setCurrent(false)

    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS + CODEX_SILENT_TURN_CONFIRM_MS)
    expect(h3.request).not.toHaveBeenCalled()
    expect(h3.endTurnLocally).not.toHaveBeenCalled()
    h3.watch.dispose()
  })

  it('settles un-echoed pending steers as unknown exactly once when a stalled turn ends', async () => {
    const h = createHarness({
      interruptImpl: async () => {
        queueMicrotask(() => h.completeTurn(TURN_ID, 'interrupted'))
        return {}
      }
    })
    h.startTurn()

    // Initial message echoed; two follow-up steers never echoed.
    h.dispatchEchoes.arm('msg-1', 1)
    h.dispatchEchoes.bindTurn('msg-1', THREAD_ID, TURN_ID, 'start')
    h.dispatchEchoes.settle('msg-1')

    h.dispatchEchoes.arm('steer-1', 2)
    h.dispatchEchoes.bindTurn('steer-1', THREAD_ID, TURN_ID, 'steer')
    h.dispatchEchoes.arm('steer-2', 3)
    h.dispatchEchoes.bindTurn('steer-2', THREAD_ID, TURN_ID, 'steer')

    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)

    expect(h.onDispatchSettledLate).toHaveBeenCalledTimes(2)
    expect(h.onDispatchSettledLate).toHaveBeenNthCalledWith(1, {
      sessionId: SESSION_ID,
      clientMessageId: 'steer-1',
      state: 'unknown',
      reason: CODEX_SILENT_TURN_UNCONFIRMED_STEER_REASON
    })
    expect(h.onDispatchSettledLate).toHaveBeenNthCalledWith(2, {
      sessionId: SESSION_ID,
      clientMessageId: 'steer-2',
      state: 'unknown',
      reason: CODEX_SILENT_TURN_UNCONFIRMED_STEER_REASON
    })
    expect(h.dispatchEchoes.heldSends().size).toBe(0)

    // Duplicate turn/completed must not settle steers again.
    h.completeTurn(TURN_ID, 'interrupted')
    expect(h.onDispatchSettledLate).toHaveBeenCalledTimes(2)
    h.watch.dispose()
  })

  it('clears all timers on teardown', async () => {
    const h = createHarness()
    h.startTurn()

    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS / 2)
    h.watch.dispose()

    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS * 2)
    expect(h.request).not.toHaveBeenCalled()
    expect(h.endTurnLocally).not.toHaveBeenCalled()
  })
})

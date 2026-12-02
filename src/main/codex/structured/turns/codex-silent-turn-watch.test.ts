import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { CodexSilentTurnWatch, watchCodexSilentTurns } from './codex-silent-turn-watch'
import { interruptCodexTurn } from './codex-structured-turn-cancellation'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'

const BUDGET = 600_000
const CONFIRM = 10_000

function harness(options: { activeTurns?: string[] } = {}) {
  const holds = { prompts: 0, liveWork: false }
  const request = vi.fn(async () => ({}))
  const forceCloseUnexpected = vi.fn(async () => true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch and interrupt read only these fields
  const session = {
    ended: false,
    threadId: 'thread',
    activeTurnIds: new Set(options.activeTurns ?? []),
    abortedTurnIds: new Set<string>(),
    turnOpenWaits: createCodexTurnOpenWaits(),
    connection: { request },
    dispatchEchoes: { hasOpened: () => true },
    prompts: {
      get sizes() {
        return { prompts: holds.prompts, journalBindings: 0 }
      }
    },
    backgroundTasks: { hasLiveWork: () => holds.liveWork },
    forceCloseUnexpected
  } as unknown as CodexSession
  const watch = new CodexSilentTurnWatch(session, () => !session.ended, {
    silentTurnBudgetMs: BUDGET,
    silentTurnInterruptTimeoutMs: 1_000,
    silentTurnConfirmMs: CONFIRM
  })
  session.silentTurnWatch = watch
  const frame = (method: string, params: Record<string, unknown> = {}): void => {
    const full = { threadId: 'thread', ...params }
    session.turnOpenWaits.observe('thread', method, full)
    if (method === 'turn/started') {
      session.activeTurnIds?.add(String(params.turnId))
    }
    if (method === 'turn/completed') {
      session.activeTurnIds?.delete(String(params.turnId))
    }
    watch.observeNotification('thread', method, full)
    watch.syncHolds()
  }
  return { session, watch, frame, holds, request, forceCloseUnexpected }
}

describe('CodexSilentTurnWatch', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('interrupts a keepalive-only turn, then force-closes when it never completes', async () => {
    const h = harness()
    h.frame('turn/started', { turnId: 't1' })
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(BUDGET / 20 - 1)
      h.frame('thread/tokenUsage/updated', { turnId: 't1' })
      h.frame('account/rateLimits/updated')
    }
    await vi.advanceTimersByTimeAsync(20)
    expect(h.request).toHaveBeenCalledWith(
      'turn/interrupt',
      { threadId: 'thread', turnId: 't1' },
      { timeoutMs: 1_000 }
    )
    expect(h.session.abortedTurnIds?.has('t1')).toBe(true)
    expect(h.forceCloseUnexpected).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(CONFIRM)
    expect(h.forceCloseUnexpected).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('lets an interrupted turn settle normally when Codex completes it', async () => {
    const h = harness()
    h.frame('turn/started', { turnId: 't1' })
    await vi.advanceTimersByTimeAsync(BUDGET)
    expect(h.request).toHaveBeenCalledTimes(1)
    h.frame('turn/completed', { turnId: 't1', turn: { id: 't1', status: 'interrupted' } })
    await vi.advanceTimersByTimeAsync(CONFIRM * 2)
    expect(h.forceCloseUnexpected).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('extends on progress with one timer, regardless of delta volume', async () => {
    const h = harness()
    h.frame('turn/started', { turnId: 't1' })
    for (let i = 0; i < 1_000; i++) {
      h.frame('item/agentMessage/delta', { turnId: 't1', delta: 'x' })
    }
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(BUDGET)
    expect(h.request).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(BUDGET)
    expect(h.request).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'tool item',
      (h: ReturnType<typeof harness>, open: boolean) =>
        h.frame(open ? 'item/started' : 'item/completed', {
          turnId: 't1',
          item: { id: 'cmd', type: 'commandExecution' }
        })
    ],
    [
      'hook',
      (h: ReturnType<typeof harness>, open: boolean) =>
        h.frame(open ? 'hook/started' : 'hook/completed', { turnId: 't1', run: { id: 'h1' } })
    ],
    [
      'prompt',
      (h: ReturnType<typeof harness>, open: boolean) => {
        h.holds.prompts = open ? 1 : 0
        h.watch.syncHolds()
      }
    ],
    [
      'background work',
      (h: ReturnType<typeof harness>, open: boolean) => {
        h.holds.liveWork = open
        h.watch.syncHolds()
      }
    ]
  ])('a held %s suspends the budget and re-arms it when cleared', async (_, hold) => {
    const h = harness()
    h.frame('turn/started', { turnId: 't1' })
    hold(h, true)
    await vi.advanceTimersByTimeAsync(BUDGET * 3)
    expect(h.request).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    hold(h, false)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(BUDGET * 2)
    expect(h.request).toHaveBeenCalledTimes(1)
  })

  it('explicit Stop cancels the watch and never force-closes', async () => {
    const h = harness()
    h.frame('turn/started', { turnId: 't1' })
    await interruptCodexTurn({ session: h.session, threadId: 'thread', turnId: 't1' })
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(BUDGET * 3)
    expect(h.request).toHaveBeenCalledTimes(1)
    expect(h.forceCloseUnexpected).not.toHaveBeenCalled()
  })

  it('explicit Stop during recovery aborts the escalation', async () => {
    const h = harness()
    h.frame('turn/started', { turnId: 't1' })
    await vi.advanceTimersByTimeAsync(BUDGET)
    await interruptCodexTurn({ session: h.session, threadId: 'thread', turnId: 't1' })
    await vi.advanceTimersByTimeAsync(CONFIRM * 2)
    expect(h.forceCloseUnexpected).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reattach watches a kept in-progress turn', async () => {
    const h = harness({ activeTurns: ['kept'] })
    h.watch.dispose()
    const watch = watchCodexSilentTurns(h.session, new Map([['s', h.session]]), 's', {
      silentTurnBudgetMs: BUDGET,
      silentTurnConfirmMs: CONFIRM
    })
    await vi.advanceTimersByTimeAsync(BUDGET)
    expect(h.request).toHaveBeenCalledWith(
      'turn/interrupt',
      { threadId: 'thread', turnId: 'kept' },
      expect.anything()
    )
    watch.dispose()
  })

  it('dispose clears the budget and a pending confirmation wait', async () => {
    const h = harness()
    h.frame('turn/started', { turnId: 't1' })
    h.watch.dispose()
    expect(vi.getTimerCount()).toBe(0)
    const again = harness()
    again.frame('turn/started', { turnId: 't1' })
    await vi.advanceTimersByTimeAsync(BUDGET)
    expect(vi.getTimerCount()).toBe(1)
    again.watch.dispose()
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(again.forceCloseUnexpected).not.toHaveBeenCalled()
  })
})

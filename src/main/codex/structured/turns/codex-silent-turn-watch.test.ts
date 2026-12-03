import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import {
  CODEX_SILENT_TURN_BUDGET_MS as BUDGET,
  CODEX_SILENT_TURN_CONFIRM_MS as CONFIRM,
  CodexSilentTurnWatch,
  watchCodexSilentTurns
} from './codex-silent-turn-watch'
import { interruptCodexTurn } from './codex-structured-turn-cancellation'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'

type Harness = ReturnType<typeof harness>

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
  const watch = new CodexSilentTurnWatch(session, () => !session.ended)
  session.silentTurnWatch = watch
  // Mirrors the adapter: turn bookkeeping first, then the watch, then holds.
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

const mcpItem = (h: Harness, open: boolean): void =>
  h.frame(open ? 'item/started' : 'item/completed', {
    turnId: 't1',
    item: { id: 'mcp', type: 'mcpToolCall' }
  })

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
      { timeoutMs: 10_000 }
    )
    expect(h.session.abortedTurnIds?.has('t1')).toBe(true)
    expect(h.forceCloseUnexpected).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(CONFIRM)
    expect(h.forceCloseUnexpected).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retries escalation after a full budget when the force-close is refused', async () => {
    const h = harness()
    h.forceCloseUnexpected.mockResolvedValue(false)
    h.frame('turn/started', { turnId: 't1' })
    await vi.advanceTimersByTimeAsync(BUDGET + CONFIRM)
    expect(h.forceCloseUnexpected).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(BUDGET - 1)
    expect(h.request).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1 + CONFIRM)
    expect(h.request).toHaveBeenCalledTimes(2)
    expect(h.forceCloseUnexpected).toHaveBeenCalledTimes(2)
    h.frame('turn/completed', { turnId: 't1' })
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

  it('progress or a user steer extends the budget once', async () => {
    const h = harness()
    h.frame('turn/started', { turnId: 't1' })
    await vi.advanceTimersByTimeAsync(BUDGET - 1_000)
    h.frame('item/completed', { turnId: 't1', item: { id: 'u', type: 'userMessage' } })
    await vi.advanceTimersByTimeAsync(BUDGET)
    expect(h.request).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(BUDGET)
    expect(h.request).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['tool item', mcpItem],
    [
      'hook',
      (h: Harness, open: boolean) =>
        h.frame(open ? 'hook/started' : 'hook/completed', { turnId: 't1', run: { id: 'h1' } })
    ],
    [
      'prompt',
      (h: Harness, open: boolean) => {
        h.holds.prompts = open ? 1 : 0
        h.watch.syncHolds()
      }
    ],
    [
      'background work',
      (h: Harness, open: boolean) => {
        h.holds.liveWork = open
        h.watch.syncHolds()
      }
    ]
  ])('a %s suspends the budget and clearing it grants a fresh one', async (_, hold) => {
    const h = harness()
    h.frame('turn/started', { turnId: 't1' })
    await vi.advanceTimersByTimeAsync(1_000)
    hold(h, true)
    await vi.advanceTimersByTimeAsync(BUDGET - 2_000)
    hold(h, false)
    await vi.advanceTimersByTimeAsync(BUDGET - 1)
    expect(h.request).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(h.request).toHaveBeenCalledTimes(1)
  })

  it('still escalates when work appears after the interrupt', async () => {
    const h = harness()
    h.frame('turn/started', { turnId: 't1' })
    await vi.advanceTimersByTimeAsync(BUDGET)
    mcpItem(h, true)
    await vi.advanceTimersByTimeAsync(CONFIRM)
    expect(h.forceCloseUnexpected).toHaveBeenCalledTimes(1)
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
    h.watch.cancelForExplicitStop()
    await vi.advanceTimersByTimeAsync(CONFIRM * 2)
    expect(h.forceCloseUnexpected).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reattach watches a kept in-progress turn and holds its open tools', async () => {
    const h = harness({ activeTurns: ['kept'] })
    h.watch.dispose()
    const kept = (items: { id: string; type: string; status?: string }[]) => [
      { threadId: 'thread', turnId: 'kept', status: 'inProgress', items }
    ]
    const sessions = new Map([['s', h.session]])
    const mcp = { id: 'mcp', type: 'mcpToolCall', status: 'inProgress' }
    const sleep = { id: 'sleep', type: 'sleep', status: 'inProgress' }
    const done = { id: 'cmd', type: 'commandExecution', status: 'completed' }
    const held = watchCodexSilentTurns(h.session, sessions, 's', kept([mcp]), {})
    await vi.advanceTimersByTimeAsync(BUDGET * 2)
    expect(h.request).not.toHaveBeenCalled()
    held.dispose()
    const sleeping = watchCodexSilentTurns(h.session, sessions, 's', kept([sleep]), {})
    await vi.advanceTimersByTimeAsync(BUDGET * 2)
    expect(h.request).not.toHaveBeenCalled()
    sleeping.dispose()
    const missing = watchCodexSilentTurns(
      h.session,
      sessions,
      's',
      kept([{ id: 'web', type: 'webSearch' }]),
      {}
    )
    await vi.advanceTimersByTimeAsync(BUDGET)
    expect(h.request).toHaveBeenCalledTimes(1)
    missing.dispose()
    h.session.abortedTurnIds?.clear()
    h.request.mockClear()
    const interrupted = watchCodexSilentTurns(
      h.session,
      sessions,
      's',
      kept([{ id: 'collab', type: 'collaborationAgent', status: 'interrupted' }]),
      {}
    )
    await vi.advanceTimersByTimeAsync(BUDGET)
    expect(h.request).toHaveBeenCalledTimes(1)
    interrupted.dispose()
    h.session.abortedTurnIds?.clear()
    const watch = watchCodexSilentTurns(h.session, sessions, 's', kept([done]), {})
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

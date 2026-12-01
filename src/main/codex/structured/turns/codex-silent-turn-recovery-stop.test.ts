import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCodexSilentTurnWatch } from './codex-silent-turn-watch'
import { createFakeSession } from './codex-silent-turn-watch.test-fixture'
import { interruptCodexTurn } from './codex-structured-turn-cancellation'

function watchFor(fake: ReturnType<typeof createFakeSession>) {
  const watch = createCodexSilentTurnWatch({
    sessionId: 'sess-1',
    session: () => fake.session,
    isCurrent: () => !fake.session.ended,
    budgetMs: 10_000,
    interruptTimeoutMs: 5_000,
    confirmMs: 5_000
  })
  fake.session.silentTurnWatch = watch
  return watch
}

const interrupts = (fake: ReturnType<typeof createFakeSession>) =>
  fake.requests.filter((request) => request.method === 'turn/interrupt').length

describe('codex silent-turn recovery and explicit Stop', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('escalates a later unconfirmed turn past 100/1,000 acknowledged Stops without scanning them', async () => {
    for (const count of [100, 1_000]) {
      const fake = createFakeSession()
      let iterations = 0
      class CountingSet extends Set<string> {
        override [Symbol.iterator]() {
          iterations += 1
          return super[Symbol.iterator]()
        }
        override values() {
          iterations += 1
          return super.values()
        }
      }
      fake.session.activeTurnIds = new CountingSet()
      const watch = watchFor(fake)
      for (let i = 0; i < count; i++) {
        const turnId = `stopped-${i}`
        fake.session.activeTurnIds.add(turnId)
        watch.observeNotification('thread-1', 'turn/started', { turn: { id: turnId } })
        await expect(
          interruptCodexTurn({ session: fake.session, threadId: 'thread-1', turnId })
        ).resolves.toEqual({ cancelled: true })
      }
      expect(fake.session.activeTurnIds.size).toBe(count)

      fake.session.activeTurnIds.add('stalled')
      watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'stalled' } })
      iterations = 0
      await vi.advanceTimersByTimeAsync(10_000 + 5_000)
      expect(interrupts(fake)).toBe(count + 1)
      expect(fake.forceCloseUnexpected).toHaveBeenCalledTimes(1)
      expect(iterations).toBe(0)
      watch.dispose()
    }
  })

  it('escalates a deferred unconfirmed turn once the other live turn completes', async () => {
    const fake = createFakeSession()
    const watch = watchFor(fake)
    fake.session.activeTurnIds?.add('other')
    fake.session.activeTurnIds?.add('stalled')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'other' } })
    await vi.advanceTimersByTimeAsync(9_000)
    watch.observeNotification('thread-1', 'item/agentMessage/delta', {
      turnId: 'other',
      delta: 'x'
    })
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'stalled' } })
    fake.setRequestImpl(async (_method, params) => {
      return params?.turnId === 'stalled' ? {} : new Promise(() => {})
    })
    await vi.advanceTimersByTimeAsync(10_000 + 5_000)
    expect(fake.forceCloseUnexpected).not.toHaveBeenCalled()
    expect(watch.holdsSteers()).toBe(true)

    fake.session.activeTurnIds?.delete('other')
    watch.observeNotification('thread-1', 'turn/completed', {
      turn: { id: 'other', status: 'completed' }
    })
    expect(fake.forceCloseUnexpected).toHaveBeenCalledTimes(1)
    watch.dispose()
  })

  it('shares the recovery interrupt with Stop through confirmation and holds steers until it settles', async () => {
    const fake = createFakeSession()
    const watch = watchFor(fake)
    let acknowledge!: () => void
    fake.setRequestImpl(
      () =>
        new Promise((resolve) => {
          acknowledge = () => resolve({})
        })
    )
    fake.session.activeTurnIds?.add('turn-1')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-1' } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(interrupts(fake)).toBe(1)

    // Stop while the recovery interrupt is unanswered: steers stay held until it settles.
    const first = interruptCodexTurn({
      session: fake.session,
      threadId: 'thread-1',
      turnId: 'turn-1'
    })
    const second = interruptCodexTurn({
      session: fake.session,
      threadId: 'thread-1',
      turnId: 'turn-1'
    })
    expect(watch.holdsSteers()).toBe(true)
    acknowledge()
    await expect(first).resolves.toEqual({ cancelled: true })
    await expect(second).resolves.toEqual({ cancelled: true })
    expect(watch.holdsSteers()).toBe(false)
    expect(interrupts(fake)).toBe(1)
    watch.dispose()
  })

  it('reuses an acknowledged recovery interrupt for a Stop during confirmation', async () => {
    const fake = createFakeSession()
    const watch = watchFor(fake)
    fake.session.activeTurnIds?.add('turn-1')
    watch.observeNotification('thread-1', 'turn/started', { turn: { id: 'turn-1' } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(interrupts(fake)).toBe(1)

    await expect(
      interruptCodexTurn({ session: fake.session, threadId: 'thread-1', turnId: 'turn-1' })
    ).resolves.toEqual({ cancelled: true })
    expect(interrupts(fake)).toBe(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fake.forceCloseUnexpected).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    watch.dispose()
  })
})

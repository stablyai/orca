import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BotItemReadReconciler, type BotItemReadReconcileOutcome } from './bot-item-read-reconciler'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

/** Each try waits on its own answer, so a test decides what it did and when. */
function tries() {
  const started: {
    botId: string
    alive: () => boolean
    answer: PromiseWithResolvers<BotItemReadReconcileOutcome>
  }[] = []
  const reconciler = new BotItemReadReconciler((botId, alive) => {
    const answer = Promise.withResolvers<BotItemReadReconcileOutcome>()
    started.push({ botId, alive, answer })
    return answer.promise
  })
  return { reconciler, started }
}

it('retries a collided bot at 250 ms doubling, six tries in all, then drops it (H15)', async () => {
  const { reconciler, started } = tries()
  reconciler.schedule('b1')
  reconciler.schedule('b1')
  for (const delay of [250, 500, 1000, 2000, 4000, 8000]) {
    await vi.advanceTimersByTimeAsync(delay - 1)
    const before = started.length
    await vi.advanceTimersByTimeAsync(1)
    expect(started.length).toBe(before + 1)
    started.at(-1)!.answer.resolve('collided')
    await vi.advanceTimersByTimeAsync(0)
  }
  expect(started).toHaveLength(6)
  expect(reconciler.pending).toBe(0)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(started).toHaveLength(6)
})

it('a try settled, cancelled or stopped while it ran neither re-arms nor touches a newer entry (H15)', async () => {
  const { reconciler, started } = tries()

  reconciler.schedule('settled')
  await vi.advanceTimersByTimeAsync(250)
  reconciler.settle('settled')
  expect(started[0].alive()).toBe(false)
  // A newer entry for the same bot, scheduled while the old try is still out.
  reconciler.schedule('settled')
  started[0].answer.resolve('collided')
  await vi.advanceTimersByTimeAsync(0)
  expect(reconciler.pending).toBe(1)
  await vi.advanceTimersByTimeAsync(250)
  expect(started).toHaveLength(2)
  expect(started[1].alive()).toBe(true)

  reconciler.schedule('deleted')
  await vi.advanceTimersByTimeAsync(250)
  const deleted = started.find((entry) => entry.botId === 'deleted')!
  reconciler.cancel('deleted')
  deleted.answer.resolve('collided')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(started.filter((entry) => entry.botId === 'deleted')).toHaveLength(1)

  reconciler.stop()
  expect(started[1].alive()).toBe(false)
  started[1].answer.resolve('collided')
  reconciler.schedule('after-stop')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(started.filter((entry) => entry.botId === 'settled')).toHaveLength(2)
  expect(started.some((entry) => entry.botId === 'after-stop')).toBe(false)
  expect(reconciler.pending).toBe(0)
})

it('stops at once when a try applies, and after a try that throws', async () => {
  const { reconciler, started } = tries()
  reconciler.schedule('applied')
  reconciler.schedule('thrown')
  await vi.advanceTimersByTimeAsync(250)
  started[0].answer.resolve('applied')
  started[1].answer.reject(new Error('bot_not_found'))
  await vi.advanceTimersByTimeAsync(60_000)
  expect(started).toHaveLength(2)
  expect(reconciler.pending).toBe(0)
})

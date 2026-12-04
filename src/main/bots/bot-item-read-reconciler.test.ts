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
    cap: number | undefined
    alive: () => boolean
    answer: PromiseWithResolvers<BotItemReadReconcileOutcome>
  }[] = []
  const reconciler = new BotItemReadReconciler((botId, cap, alive) => {
    const answer = Promise.withResolvers<BotItemReadReconcileOutcome>()
    started.push({ botId, cap, alive, answer })
    return answer.promise
  })
  return { reconciler, started }
}

/** Runs the next armed try. */
const nextTry = () => vi.advanceTimersToNextTimerAsync()

it('retries a collided bot six tries in all, one entry however often it is scheduled, then drops it (H15)', async () => {
  const { reconciler, started } = tries()
  reconciler.schedule('b1', undefined)
  reconciler.schedule('b1', undefined)
  for (let round = 0; round < 20 && reconciler.pending > 0; round++) {
    await nextTry()
    started.forEach((entry) => entry.answer.resolve('collided'))
    await vi.advanceTimersByTimeAsync(0)
  }
  expect(started).toHaveLength(6)
  expect(reconciler.pending).toBe(0)
  await vi.runAllTimersAsync()
  expect(started).toHaveLength(6)
})

it('tries a bot at the latest cap any coalesced call asked for, and at the watermark once one asked for none', async () => {
  const { reconciler, started } = tries()
  reconciler.schedule('capped', 40)
  reconciler.schedule('capped', 60)
  reconciler.schedule('capped', 50)
  reconciler.schedule('open', 40)
  reconciler.schedule('open', undefined)
  reconciler.schedule('open', 60)
  await nextTry()
  await nextTry()
  expect(started.map(({ botId, cap }) => [botId, cap])).toEqual([
    ['capped', 60],
    ['open', undefined]
  ])
})

it('tries again at the wider cap a call asked for while an applied try ran', async () => {
  const { reconciler, started } = tries()
  reconciler.schedule('raised', 40)
  reconciler.schedule('opened', 40)
  await nextTry()
  await nextTry()
  reconciler.schedule('raised', 60)
  reconciler.schedule('opened', undefined)
  started.forEach((entry) => entry.answer.resolve('applied'))
  await vi.advanceTimersByTimeAsync(0)
  expect(reconciler.pending).toBe(2)
  await nextTry()
  await nextTry()
  expect(started.slice(2).map(({ botId, cap }) => [botId, cap])).toEqual([
    ['raised', 60],
    ['opened', undefined]
  ])
  started.forEach((entry) => entry.answer.resolve('applied'))
  await vi.advanceTimersByTimeAsync(0)
  expect(reconciler.pending).toBe(0)
})

it('a settle below the cursor a bot waits for leaves it waiting; one that covers it retires it', async () => {
  const { reconciler, started } = tries()
  reconciler.schedule('b1', undefined)
  reconciler.settle('b1', 40)
  reconciler.schedule('b2', 60)
  reconciler.settle('b2', 40)
  expect(reconciler.pending).toBe(2)
  reconciler.settle('b1', undefined)
  reconciler.settle('b2', 60)
  expect(reconciler.pending).toBe(0)
  await vi.runAllTimersAsync()
  expect(started).toHaveLength(0)
})

it('a try settled, cancelled or stopped while it ran neither re-arms nor touches a newer entry (H15)', async () => {
  const { reconciler, started } = tries()

  reconciler.schedule('settled', undefined)
  await nextTry()
  reconciler.settle('settled', undefined)
  expect(started[0].alive()).toBe(false)
  // A newer entry for the same bot, scheduled while the old try is still out.
  reconciler.schedule('settled', undefined)
  started[0].answer.resolve('collided')
  await vi.advanceTimersByTimeAsync(0)
  expect(reconciler.pending).toBe(1)
  await nextTry()
  expect(started).toHaveLength(2)
  expect(started[1].alive()).toBe(true)

  reconciler.schedule('deleted', undefined)
  await nextTry()
  const deleted = started.find((entry) => entry.botId === 'deleted')!
  reconciler.cancel('deleted')
  deleted.answer.resolve('collided')
  await vi.runAllTimersAsync()
  expect(started.filter((entry) => entry.botId === 'deleted')).toHaveLength(1)

  reconciler.stop()
  expect(started[1].alive()).toBe(false)
  started[1].answer.resolve('collided')
  reconciler.schedule('after-stop', undefined)
  await vi.runAllTimersAsync()
  expect(started.filter((entry) => entry.botId === 'settled')).toHaveLength(2)
  expect(started.some((entry) => entry.botId === 'after-stop')).toBe(false)
  expect(reconciler.pending).toBe(0)
})

it('stops at once when a try applies, and after a try that throws', async () => {
  const { reconciler, started } = tries()
  reconciler.schedule('applied', undefined)
  reconciler.schedule('thrown', undefined)
  await nextTry()
  await nextTry()
  started[0].answer.resolve('applied')
  started[1].answer.reject(new Error('bot_not_found'))
  await vi.runAllTimersAsync()
  expect(started).toHaveLength(2)
  expect(reconciler.pending).toBe(0)
})

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOrcaAwayStatus } from './orca-away-status'

beforeEach(() => {
  vi.useFakeTimers({ now: 100_000 })
})
afterEach(() => {
  vi.useRealTimers()
})

function watch(read: Promise<number | null>) {
  let tell!: (since: number | null) => void
  const status = createOrcaAwayStatus({
    readSince: () => read,
    onSinceChanged: (callback) => {
      tell = callback
      return () => {}
    }
  })
  const changes: [boolean, number][] = []
  status.subscribe(() => {
    const shown = status.getState().shownGap !== null
    if (shown !== (changes.at(-1)?.[0] ?? false)) {
      changes.push([shown, Date.now()])
    }
  })
  return { changes, tell, status }
}

it('stays silent under two seconds, never flickers between tries and leaves when Orca is back', async () => {
  const { changes, tell, status } = watch(Promise.resolve(null))
  tell(100_000)
  // Send must wait from the loss: a message sent in the silent seconds would vanish.
  expect(status.getState().away).toBe(true)
  await vi.advanceTimersByTimeAsync(1_900)
  tell(null)
  expect(status.getState().away).toBe(false)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(changes).toEqual([])

  const lost = Date.now()
  tell(lost)
  await vi.advanceTimersByTimeAsync(5_000)
  // Back for a moment, then lost again by the next crash.
  tell(null)
  await vi.advanceTimersByTimeAsync(500)
  tell(Date.now())
  await vi.advanceTimersByTimeAsync(5_000)
  const back = Date.now()
  tell(null)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(changes).toEqual([
    [true, lost + 2_000],
    [false, back + 1_000]
  ])
})

it('shows at once when somebody tries to send, for at least two seconds, and only during a gap', async () => {
  const { changes, tell, status } = watch(Promise.resolve(null))
  status.getState().showNow()
  expect(changes).toEqual([])
  tell(100_000)
  await vi.advanceTimersByTimeAsync(500)
  status.getState().showNow()
  await vi.advanceTimersByTimeAsync(200)
  tell(null)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(changes).toEqual([
    [true, 100_500],
    [false, 102_500]
  ])
})

it('counts from the loss in a window that loads during it, and trusts newer news over that read', async () => {
  const late = watch(Promise.resolve(98_500))
  await vi.advanceTimersByTimeAsync(3_000)
  expect(late.changes).toEqual([[true, 100_500]])

  const read = Promise.withResolvers<number | null>()
  const stale = watch(read.promise)
  stale.tell(null)
  read.resolve(90_000)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(stale.changes).toEqual([])
})

// A read's tripwire guards the Git execs the read starts. A timer the read left behind runs in its
// async context after the read ended, and is not the read: it must not be refused on its behalf.
import { expect, it } from 'vitest'
import { throwIfWslStopTripped, withWslStopTripwire } from './wsl-stop-tripwire-scope'

const stopped = (): void => {
  throw new Error('stopped')
}

it('refuses inside the read, and not in a timer the read left behind once it ended', async () => {
  let leftBehind: () => void = () => {}
  const timerRan = new Promise<void>((resolve) => {
    leftBehind = resolve
  })
  let checkInTimer: unknown = 'not run'
  await withWslStopTripwire(stopped, async () => {
    expect(() => throwIfWslStopTripped()).toThrow('stopped')
    queueMicrotask(() => {
      setImmediate(() => {
        try {
          throwIfWslStopTripped()
          checkInTimer = 'allowed'
        } catch (error) {
          checkInTimer = error
        }
        leftBehind()
      })
    })
  })
  await timerRan
  expect(checkInTimer).toBe('allowed')
})

it('still checks an outer read that is running when an inner one has ended', async () => {
  await withWslStopTripwire(stopped, async () => {
    await withWslStopTripwire(
      () => {},
      async () => {}
    )
    expect(() => throwIfWslStopTripped()).toThrow('stopped')
  })
})

it('checks an outer read from inside a live inner one', async () => {
  await withWslStopTripwire(stopped, async () => {
    await withWslStopTripwire(
      () => {},
      async () => {
        expect(() => throwIfWslStopTripped()).toThrow('stopped')
      }
    )
  })
})

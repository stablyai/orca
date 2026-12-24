import { afterEach, expect, it } from 'vitest'
import {
  chooseCompleteQuit,
  clearHostQuitPending,
  confirmCompleteQuit,
  markHostQuitPending
} from './host-shutdown-state'

afterEach(clearHostQuitPending)

it('keeps the complete-quit choice when the terminal check finishes during ordinary quit', async () => {
  const check = Promise.withResolvers<boolean>()
  const confirmed = confirmCompleteQuit(() => check.promise)
  markHostQuitPending()
  // ast-grep-ignore: test-no-wall-clock -- The deferred completion drives the race; the deadline is only a bound.
  const chosen = chooseCompleteQuit(Date.now() + 5_000)
  check.resolve(true)
  await expect(confirmed).resolves.toBe(true)
  await expect(chosen).resolves.toBe(true)
})

it('declines a confirmation begun after teardown has chosen ordinary quit', async () => {
  markHostQuitPending()
  await expect(chooseCompleteQuit(0)).resolves.toBe(false)
  await expect(confirmCompleteQuit(async () => true)).resolves.toBe(false)
})

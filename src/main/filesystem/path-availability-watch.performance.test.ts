// Incident: folders on a dead network mount never answer a stat, and four of them held all four
// Node file threads, which stopped every other file read in the app.
import type * as FsPromises from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { watchForPathAvailability } from './path-availability-watch'

let hanging = 0
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof FsPromises>()),
  stat: () => {
    hanging += 1
    return new Promise(() => {})
  }
}))

it('leaves a file thread free however many waited-for folders never answer', async () => {
  vi.useFakeTimers()
  const stops = Array.from({ length: 8 }, (_, i) =>
    watchForPathAvailability(`/mnt/dead-${i}/repo`, () => {})
  )
  await vi.advanceTimersByTimeAsync(120_000)
  stops.forEach((stop) => stop())
  vi.useRealTimers()
  expect(hanging).toBe(3)
})

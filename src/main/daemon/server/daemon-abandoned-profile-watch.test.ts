import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DaemonAbandonedProfileWatch } from './daemon-abandoned-profile-watch'

// Firing early would kill terminals an app can still reach.
const MINUTE = 60_000
let folderMissing: boolean
let folder: string
let unreachable: boolean
let abandoned: number
let watch: DaemonAbandonedProfileWatch

beforeEach(() => {
  vi.useFakeTimers()
  folderMissing = true
  folder = '/profile/daemon'
  unreachable = true
  abandoned = 0
  watch = new DaemonAbandonedProfileWatch({
    tokenPath: () => `${folder}/daemon.token`,
    isUnreachable: () => unreachable,
    isFolderMissing: async (checked) => checked === folder && folderMissing,
    onAbandoned: () => {
      abandoned++
    }
  })
  watch.start()
})

afterEach(() => {
  watch.stop()
  vi.useRealTimers()
})

it('ends the daemon once, after its profile folder has been gone for ten minutes', async () => {
  await vi.advanceTimersByTimeAsync(9 * MINUTE)
  expect(abandoned).toBe(0)
  await vi.advanceTimersByTimeAsync(1 * MINUTE)
  expect(abandoned).toBe(1)
  await vi.advanceTimersByTimeAsync(120 * MINUTE)
  expect(abandoned).toBe(1)
})

it('keeps sessions while the folder exists or a client is connected', async () => {
  folderMissing = false
  await vi.advanceTimersByTimeAsync(600 * MINUTE)
  folderMissing = true
  unreachable = false
  await vi.advanceTimersByTimeAsync(600 * MINUTE)
  expect(abandoned).toBe(0)
})

it('starts over when the folder comes back between the two checks', async () => {
  await vi.advanceTimersByTimeAsync(6 * MINUTE)
  folderMissing = false
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  folderMissing = true
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(abandoned).toBe(0)
})

it('gives a folder the daemon moved to its own two checks', async () => {
  await vi.advanceTimersByTimeAsync(6 * MINUTE)
  folder = '/moved/daemon'
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  expect(abandoned).toBe(0)
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  expect(abandoned).toBe(1)
})

import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  DaemonAbandonedProfileWatch,
  type AbandonedProfileWatchOptions
} from './daemon-abandoned-profile-watch'

// Firing early would kill terminals an app can still reach.
const MINUTE = 60_000
let folderMissing: boolean
let folder: string
let canRetire: boolean
let abandoned: number
let watch: DaemonAbandonedProfileWatch

beforeEach(() => {
  vi.useFakeTimers()
  folderMissing = true
  folder = '/profile/daemon'
  canRetire = true
  abandoned = 0
})

function startWatch(overrides: Partial<AbandonedProfileWatchOptions> = {}): void {
  watch = new DaemonAbandonedProfileWatch({
    tokenPath: () => `${folder}/daemon.token`,
    endpointLost: () => true,
    canRetire: () => canRetire,
    isFolderMissing: async (checked) => checked === folder && folderMissing,
    onAbandoned: () => {
      abandoned++
    },
    ...overrides
  })
  watch.start()
}

afterEach(() => {
  watch.stop()
  vi.useRealTimers()
})

it('ends the daemon once, after its profile folder has been gone for ten minutes', async () => {
  startWatch()
  await vi.advanceTimersByTimeAsync(9 * MINUTE)
  expect(abandoned).toBe(0)
  await vi.advanceTimersByTimeAsync(1 * MINUTE)
  expect(abandoned).toBe(1)
  await vi.advanceTimersByTimeAsync(120 * MINUTE)
  expect(abandoned).toBe(1)
})

it('keeps sessions while the folder exists or a client is connected', async () => {
  startWatch()
  folderMissing = false
  await vi.advanceTimersByTimeAsync(600 * MINUTE)
  folderMissing = true
  canRetire = false
  await vi.advanceTimersByTimeAsync(600 * MINUTE)
  expect(abandoned).toBe(0)
})

it('starts over when the folder comes back between the two checks', async () => {
  startWatch()
  await vi.advanceTimersByTimeAsync(6 * MINUTE)
  folderMissing = false
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  folderMissing = true
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(abandoned).toBe(0)
})

it('gives a folder the daemon moved to its own two checks', async () => {
  startWatch()
  await vi.advanceTimersByTimeAsync(6 * MINUTE)
  folder = '/moved/daemon'
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  expect(abandoned).toBe(0)
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  expect(abandoned).toBe(1)
})

it('checks the deleted headless profile when its socket is still published', async () => {
  const profile = join(tmpdir(), 'isolated-profile')
  startWatch({
    tokenPath: () => join(profile, 'daemon', 'daemon.token'),
    endpointLost: () => false,
    headlessTestProfile: `  ${profile}${sep}daemon${sep}..  `,
    isFolderMissing: async (checked) => checked === profile
  })
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(abandoned).toBe(1)
})

it('keeps the terminal if a handover changes profiles during the second folder check', async () => {
  let move = false
  startWatch({
    isFolderMissing: async () => {
      if (move) {
        folder = '/restored/daemon'
      }
      return true
    }
  })
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  move = true
  await vi.advanceTimersByTimeAsync(5 * MINUTE)
  expect(abandoned).toBe(0)
})

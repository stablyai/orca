import { afterEach, expect, it, vi } from 'vitest'

const STALLED_DIR = '/Volumes/offline-share/project'

// A folder on a mount that stopped answering never settles its listing.
vi.mock('../../native-chat/transcript-filesystem/wsl-transcript-fs-access', () => ({
  wslGatedLstat: vi.fn(),
  wslGatedReaddir: vi.fn(() => new Promise(() => {}))
}))

const { SessionSearchDirectoryListings } = await import('./session-search-directory-listings')

afterEach(() => {
  vi.useRealTimers()
})

it('stops waiting on a listing that never answers and keeps it unverified', async () => {
  vi.useFakeTimers()
  const pending = new SessionSearchDirectoryListings().namesIn(STALLED_DIR)

  await vi.advanceTimersByTimeAsync(5_000)

  await expect(pending).resolves.toMatchObject({ listed: false, missing: false })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitHubPRRefreshCandidate } from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  WSL_UNC_RUNNING_LEASE_MS: 15_000,
  wslDistroForPath: () => 'Ubuntu',
  blockedWslDistroForPath: async () => ({ distro: 'Ubuntu', state: 'stopped' })
}))
vi.mock('../../../wsl/discovery/wsl-background-distro-gate', () => ({
  onWslDistroGateNote: () => () => {}
}))
vi.mock('../../../wsl/discovery/wsl-running-distro-cache', () => ({
  onConfirmedRunningWslDistros: () => () => {}
}))

import { PRRefreshQueue, type PRRefreshQueueEntry } from './pr-refresh-queue'
import { refreshKey } from './pr-refresh-candidate-policy'
import { StoppedWslPRHolds } from './pr-refresh-stopped-wsl-gate'

const NOW = 1_000_000
const repoPath = '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo'

function entry(key: string, row: Partial<GitHubPRRefreshCandidate> = {}): PRRefreshQueueEntry {
  return {
    key,
    candidate: {
      cacheKey: key,
      repoId: 'repo-1',
      repoPath,
      repoKind: 'git',
      branch: 'feature/x',
      isBare: false,
      isSelected: false,
      ...row
    },
    aliases: new Map(),
    reason: 'visible',
    priority: 40,
    dueAt: NOW,
    queuedAt: 1
  }
}

let queue: PRRefreshQueue
let holds: StoppedWslPRHolds
const schedule = vi.fn()

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  queue = new PRRefreshQueue(() => {})
  holds = new StoppedWslPRHolds(queue, schedule)
  schedule.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the hold on a PR row skipped for a stopped WSL distro', () => {
  it('caps a no-PR row at 120 s, not its 15 min interval', async () => {
    await holds.skip(entry('no-pr', { cachedHasPR: false, cachedFetchedAt: NOW - 3_600_000 }))
    expect(queue.backgroundGateUntil('no-pr')).toBe(NOW + 120_000)
  })

  it("holds a settled row at least the running list's 15 s lease", async () => {
    await holds.skip(entry('merged', { cachedPRState: 'merged', cachedChecksStatus: 'success' }))
    expect(queue.backgroundGateUntil('merged')).toBe(NOW + 15_000)
  })

  it('never shortens a longer gate, such as an error backoff', async () => {
    queue.protectBackgroundUntil('backoff', NOW + 600_000)
    await holds.skip(entry('backoff'))
    expect(queue.backgroundGateUntil('backoff')).toBe(NOW + 600_000)
  })

  it("leaves a paired client's hosted gate alone", async () => {
    await holds.skip(entry('hosted::row'))
    expect(queue.backgroundGateUntil('hosted::row')).toBe(0)
  })

  it('lets a held row read at once when its distro runs', async () => {
    const row = entry('row')
    row.key = refreshKey(row.candidate)
    await holds.skip(row)
    queue.enqueue(row.candidate, 'visible', 40, 7, true)
    expect(queue.get(row.key)?.dueAt).toBe(NOW + 120_000)

    holds.release(['ubuntu'])

    expect(queue.backgroundGateUntil(row.key)).toBe(NOW)
    expect(queue.get(row.key)?.dueAt).toBe(NOW)
    expect(schedule).toHaveBeenCalledTimes(1)
  })

  it("keeps a row's hold when another distro runs", async () => {
    await holds.skip(entry('row'))
    holds.release(['Debian'])
    expect(queue.backgroundGateUntil('row')).toBe(NOW + 120_000)
    expect(schedule).not.toHaveBeenCalled()
  })
})

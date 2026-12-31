// Guards #72020: a manually refreshed PR whose mergeability GitHub is still computing gets one
// read, then its regular follow-up 30s later, never an extra fast re-read.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  GitHubPRRefreshCandidate,
  PRRefreshOutcome
} from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { PreparedPRBranchRead } from '../../client/lookup/pr-branch-read-resources'

const preparePRBranchRead = vi.hoisted(() => vi.fn())
vi.mock('../../client/lookup/pr-for-branch-outcome', () => ({ preparePRBranchRead }))
vi.mock('./pr-refresh-rate-limit-gate', () => ({
  prRefreshRateLimitPausedUntil: async () => null
}))

type Cadence = 'default' | 'off'
let reads: Map<string, number[]>

function readOutcome(mergeable = false): PRRefreshOutcome {
  return {
    kind: 'found',
    fetchedAt: Date.now(),
    pr: {
      number: 1,
      title: 'PR',
      state: 'open',
      url: 'https://github.com/org/repo/pull/1',
      checksStatus: 'success',
      updatedAt: '2026-12-17T00:00:00Z',
      mergeable: mergeable ? 'MERGEABLE' : 'UNKNOWN',
      mergeStateStatus: mergeable ? 'CLEAN' : 'UNKNOWN'
    }
  }
}

function countingRead(_repoPath: string, branch: string, mergeable = false): PreparedPRBranchRead {
  const prepared: PreparedPRBranchRead = {
    key: branch,
    matchesRequest: () => true,
    reprepare: async () => prepared,
    cached: () => null,
    isCurrent: () => true,
    accepts: () => true,
    didRead: () => true,
    release: () => {},
    hold: () => () => {},
    readResult: async (settle) => {
      reads.set(branch, [...(reads.get(branch) ?? []), Date.now()])
      const raw = readOutcome(mergeable)
      const outcome = settle ? settle(raw, { retained: true, current: () => true }) : raw
      return { outcome, sequence: reads.get(branch)!.length, current: () => true }
    },
    canRetain: () => true,
    scheduleError: () => {},
    pending: () => null,
    withExecution: (operation) => operation(),
    read: async () => readOutcome(mergeable)
  }
  return prepared
}

async function manualRefreshOnce(
  count: number,
  options: { selected?: boolean; cadence?: Cadence } = {}
) {
  const policy = await import('#shared/source-control/hosted-review/review-refresh-policy')
  policy.setPRAutoRefreshCadence(options.cadence ?? 'default')
  const { setPRRefreshRendererPort } = await import('./pr-refresh-renderer-port')
  setPRRefreshRendererPort({ isRendererOpen: () => true, sendToTrustedUI: () => {} })
  const coordinator = await import('./pr-refresh-coordinator')
  const candidates: GitHubPRRefreshCandidate[] = Array.from({ length: count }, (_, i) => ({
    cacheKey: `local::/repo::b${i}`,
    repoId: 'repo-1',
    repoPath: '/repo',
    repoKind: 'git',
    worktreeId: `wt-${i}`,
    branch: `b${i}`,
    isBare: false,
    isSelected: options.selected ?? true
  }))
  coordinator.reportVisiblePRRefreshCandidates(candidates, 1, 1)
  await Promise.all(candidates.map((candidate) => coordinator.refreshPRNow(candidate, 'manual')))
}

const total = () => [...reads.values()].reduce((sum, times) => sum + times.length, 0)
const advanceTo = (ms: number) => vi.advanceTimersByTimeAsync(ms - (Date.now() - START))
const START = new Date('2026-12-17T12:00:00Z').getTime()

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(START)
  reads = new Map()
  preparePRBranchRead
    .mockReset()
    .mockImplementation(async (...args: [string, string]) => countingRead(...args))
})

afterEach(() => {
  vi.useRealTimers()
})

it('reads one pending PR once, then once more at its 30s follow-up', async () => {
  await manualRefreshOnce(1)
  await advanceTo(29_000)
  expect(total()).toBe(1)
  await advanceTo(31_000)
  expect(total()).toBe(2)
})

// #72409: GitHub events do not announce when a pending PR becomes mergeable.
it('reads a covered pending PR at 30s, then waits five minutes once mergeable', async () => {
  const { prEventListener } = await import('./pr-event-listener')
  using _coverage = vi.spyOn(prEventListener, 'covers').mockReturnValue(true)
  await manualRefreshOnce(1)
  preparePRBranchRead.mockImplementation(async (repo, branch) => countingRead(repo, branch, true))
  await advanceTo(330_000)
  expect(reads.get('b0')).toEqual([START, START + 30_000, START + 330_000])
})

it.each([10, 100])('makes one read per PR in the first 29s for %i pending PRs', async (n) => {
  await manualRefreshOnce(n)
  await advanceTo(29_000)
  expect(total()).toBe(n)
})

it.each([10, 100])('keeps %i pending PRs at one read per 30s at most', async (n) => {
  await manualRefreshOnce(n)
  await advanceTo(10 * 60_000)
  for (const times of reads.values()) {
    expect(times.length).toBeLessThanOrEqual(1 + 20)
    for (let i = 1; i < times.length; i += 1) {
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(30_000)
    }
  }
})

it.each([10, 100])('makes no further read of %i pending PRs with Auto-refresh Off', async (n) => {
  await manualRefreshOnce(n, { cadence: 'off' })
  await advanceTo(10 * 60_000)
  expect(total()).toBe(n)
})

it.each([10, 100])(
  'reads %i pending PRs that are not selected at most every 2 minutes',
  async (n) => {
    await manualRefreshOnce(n, { selected: false })
    await advanceTo(10 * 60_000)
    for (const times of reads.values()) {
      expect(times.length).toBeLessThanOrEqual(1 + 5)
    }
  }
)

it('keeps foreground re-exposure freshness at 60s for a pending PR under Reduced and Off', async () => {
  const policy = await import('#shared/source-control/hosted-review/review-refresh-policy')
  const candidatePolicy = await import('./pr-refresh-candidate-policy')
  const candidate: GitHubPRRefreshCandidate = {
    cacheKey: 'local::/repo::pending',
    repoId: 'repo-1',
    repoPath: '/repo',
    repoKind: 'git',
    worktreeId: 'wt-pending',
    branch: 'pending',
    isBare: false,
    isSelected: true,
    cachedFetchedAt: START,
    cachedHasPR: true,
    cachedPRState: 'open',
    cachedChecksStatus: 'success',
    cachedMergeable: 'UNKNOWN',
    cachedMergeStateStatus: 'UNKNOWN'
  }
  policy.setPRAutoRefreshCadence('default')
  expect(candidatePolicy.refreshIntervalForCandidate(candidate)).toBe(30_000)
  expect(candidatePolicy.foregroundAgeMs(candidate)).toBe(60_000)
  expect(candidatePolicy.foregroundExposureAgeMs(candidate, 'visible', 80, true)).toBeNull()

  for (const cadence of ['reduced', 'off'] as const) {
    policy.setPRAutoRefreshCadence(cadence)
    expect(candidatePolicy.foregroundAgeMs(candidate)).toBe(60_000)
    expect(candidatePolicy.foregroundExposureAgeMs(candidate, 'visible', 80, true)).toBe(60_000)
  }
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  GitHubPRRefreshCandidate,
  PRRefreshOutcome
} from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { setPRAutoRefreshCadence } from '../../../../shared/source-control/hosted-review/review-refresh-policy'
import type { PreparedPRBranchRead } from '../../client/lookup/pr-for-branch-outcome'

const preparePRBranchReadMock = vi.hoisted(() => vi.fn())
const rateLimitPausedUntilMock = vi.hoisted(() => vi.fn())

vi.mock('../../client/lookup/pr-for-branch-outcome', () => ({
  preparePRBranchRead: preparePRBranchReadMock
}))

vi.mock('./pr-refresh-rate-limit-gate', () => ({
  prRefreshRateLimitPausedUntil: rateLimitPausedUntilMock
}))

import { MANUAL_MERGEABILITY_PENDING_REFRESH_MS } from './pr-refresh-candidate-policy'
import { PRRefreshEventPublisher } from './pr-refresh-event-publisher'
import { PRRefreshPacing } from './pr-refresh-pacing'
import { PRRefreshQueue } from './pr-refresh-queue'
import { PRRefreshQueueDrainer } from './pr-refresh-queue-drainer'
import { setPRRefreshRendererPort } from './pr-refresh-renderer-port'
import { PRRefreshRetryState } from './pr-refresh-retry-state'
import { PRRefreshVisibility } from './pr-refresh-visibility'

function makeCandidate(
  branch: string,
  overrides: Partial<GitHubPRRefreshCandidate> = {}
): GitHubPRRefreshCandidate {
  return {
    cacheKey: `local::/repo::${branch}`,
    repoId: 'repo-1',
    repoPath: '/repo',
    repoKind: 'git',
    worktreeId: `wt-${branch}`,
    branch,
    isBare: false,
    isSelected: false,
    ...overrides
  }
}

function unknownMergeableOutcome(): PRRefreshOutcome {
  return {
    kind: 'found',
    fetchedAt: Date.now(),
    pr: {
      number: 70440,
      title: 'Example PR',
      state: 'open',
      url: 'https://github.com/org/repo/pull/70440',
      checksStatus: 'success',
      updatedAt: '2026-12-16T00:00:00Z',
      mergeable: 'UNKNOWN',
      mergeStateStatus: 'UNKNOWN'
    }
  }
}

function createHarness() {
  const retry = new PRRefreshRetryState()
  const visibility = new PRRefreshVisibility()
  const queue = new PRRefreshQueue((key) => {
    if (!visibility.has(key)) {
      retry.reset(key)
    }
  })
  const pacing = new PRRefreshPacing()
  const events = new PRRefreshEventPublisher()
  const drainer = new PRRefreshQueueDrainer(queue, pacing, visibility, retry, events)
  return { queue, visibility, drainer }
}

function stubUnknownReads(): { readCount: () => number } {
  let reads = 0
  preparePRBranchReadMock.mockImplementation(async () => {
    const prepared: PreparedPRBranchRead = {
      key: 'test-key',
      matchesRequest: () => true,
      reprepare: async () => prepared,
      cached: () => null,
      isCurrent: () => true,
      accepts: () => true,
      didRead: () => true,
      release: () => {},
      hold: () => () => {},
      readResult: async (settle) => {
        reads += 1
        const raw = unknownMergeableOutcome()
        const settled = settle ? settle(raw, { retained: true, current: () => true }) : raw
        return { outcome: settled, sequence: reads, current: () => true }
      },
      canRetain: () => true,
      scheduleError: () => {},
      pending: () => null,
      withExecution: (op) => op(),
      read: async () => unknownMergeableOutcome()
    }
    return prepared
  })
  return { readCount: () => reads }
}

describe('pending-mergeability bounded follow-up re-reads', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'))
    setPRAutoRefreshCadence('off')
    setPRRefreshRendererPort({ isRendererOpen: () => true, sendToTrustedUI: () => {} })
    preparePRBranchReadMock.mockReset()
    rateLimitPausedUntilMock.mockReset().mockResolvedValue(null)
  })

  afterEach(() => {
    vi.useRealTimers()
    setPRAutoRefreshCadence('default')
    setPRRefreshRendererPort(null)
  })

  it('triggers exactly one 2.5s follow-up re-read for a non-manual foreground read with UNKNOWN', async () => {
    const { readCount } = stubUnknownReads()
    const { queue, visibility, drainer } = createHarness()
    const candidate = makeCandidate('feature/foreground', { isSelected: true })

    visibility.report([candidate], 1, 1)
    queue.enqueue(candidate, 'active', 80, 1)
    drainer.schedule()

    await vi.advanceTimersByTimeAsync(0)
    expect(readCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(MANUAL_MERGEABILITY_PENDING_REFRESH_MS - 1)
    expect(readCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(readCount()).toBe(2)

    // A second UNKNOWN outcome must not chain another pending-mergeability re-read.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(readCount()).toBe(2)

    // Selected visible non-manual reads also get one bounded 2.5s follow-up and stop.
    const selectedVisible = makeCandidate('feature/selected-visible', { isSelected: true })
    visibility.report([candidate, selectedVisible], 2, 1)
    queue.enqueue(selectedVisible, 'visible', 80, 1)
    drainer.schedule()

    await vi.advanceTimersByTimeAsync(0)
    expect(readCount()).toBe(3)
    await vi.advanceTimersByTimeAsync(MANUAL_MERGEABILITY_PENDING_REFRESH_MS)
    expect(readCount()).toBe(4)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(readCount()).toBe(4)
  })

  it('triggers zero follow-up re-reads for background or hidden reads with UNKNOWN', async () => {
    const { readCount } = stubUnknownReads()
    const { queue, visibility, drainer } = createHarness()
    const unselected = makeCandidate('feature/background', { isSelected: false })
    const swrSelected = makeCandidate('feature/swr', { isSelected: true })
    const hidden = makeCandidate('feature/hidden', { isSelected: true })

    visibility.report([unselected, swrSelected], 1, 1)

    queue.enqueue(unselected, 'visible', 40, 1)
    drainer.schedule()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(readCount()).toBe(1)

    queue.enqueue(swrSelected, 'swr', 40, 1)
    drainer.schedule()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(readCount()).toBe(2)

    queue.enqueue(hidden, 'active', 80, 1)
    drainer.schedule()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(readCount()).toBe(3)
  })
})

import { expect, it, vi } from 'vitest'
import type { PRRefreshOutcome } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type * as DistroGate from '../../wsl/discovery/wsl-background-distro-gate'
import { schedulePRWatchRead } from '../pull-requests/refresh/pr-refresh-coordinator'
import { PRRefreshQueue } from '../pull-requests/refresh/pr-refresh-queue'
import {
  prWatchQueueKey,
  schedulePRWatchEntry
} from '../pull-requests/refresh/pr-refresh-watch-jobs'
import { PRBotReviewScan, type ChatWatch } from './pr-bot-review-scan'
import { fetchPRReviewObservations } from './pr-review-observations'
import type { PRWatchRead, PRWatchReadValues, PRWatchStorage } from './pr-watch-storage'
import { prWatchCandidate, type PRWatchWorkspace } from './pr-watch-types'

vi.mock('../pull-requests/refresh/pr-refresh-coordinator', () => ({ schedulePRWatchRead: vi.fn() }))
vi.mock('./pr-review-observations', () => ({ fetchPRReviewObservations: vi.fn() }))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => 'stopped'
}))

const prKey = 'github.com/example/orca#12'
const queueKey = prWatchQueueKey({ prKey })
const start = Date.parse('2026-01-02T00:00:00Z')
const workspace: PRWatchWorkspace = {
  repoId: 'orca',
  repoKind: 'git',
  repoPath: '/orca',
  checkoutPath: '/orca',
  branch: 'owner',
  connectionId: null
}

function fixture(chatWorkspace: () => Promise<PRWatchWorkspace | null> = async () => workspace) {
  let now = start
  let current: ChatWatch | undefined = {
    candidate: prWatchCandidate(workspace, 12),
    lastActionAt: now
  }
  const queue = new PRRefreshQueue(() => {})
  vi.mocked(schedulePRWatchRead).mockImplementation((job, candidate, dueAt, options) => {
    schedulePRWatchEntry(queue, job, candidate, dueAt, options?.defer ?? false, options?.plan)
  })
  const database: PRWatchStorage = {
    readOnly: false,
    isClosed: false,
    async read<O extends PRWatchRead>(op: O): Promise<PRWatchReadValues[O['kind']]> {
      if (op.kind !== 'review-owners') {
        throw new Error(`Unexpected read: ${op.kind}`)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the review-owners result is returned.
      return ['owner'] as PRWatchReadValues[O['kind']]
    },
    async write(op) {
      throw new Error(`Unexpected write: ${op.kind}`)
    }
  }
  const scan = new PRBotReviewScan(
    { database, logger: { warn: () => {} }, chatWorkspace },
    {
      now: () => now,
      current: () => current,
      active: () => true,
      finish: (_, run) => run(),
      end: async (_, watch) => {
        if (current === watch) {
          current = undefined
          queue.delete(queueKey)
        }
      },
      owe: () => {}
    }
  )
  const reads = (state: 'merged' | 'open' = 'merged') => {
    if (!current) {
      throw new Error('Expected an active watch')
    }
    const result: Extract<PRRefreshOutcome, { kind: 'found' }> = {
      kind: 'found',
      fetchedAt: now,
      pr: {
        number: 12,
        title: 'Review watch',
        state,
        url: 'https://github.com/example/orca/pull/12',
        updatedAt: new Date(now).toISOString(),
        mergeable: 'MERGEABLE',
        checksStatus: 'success',
        checksFinal: true,
        headSha: 'a'.repeat(40),
        prRepo: { host: 'github.com', owner: 'example', repo: 'orca' }
      }
    }
    return scan.accept(prKey, current, result)
  }
  return {
    reads,
    queued: () => queue.get(queueKey),
    current: () => current,
    nextRead: (at: number) => {
      now = at
      queue.delete(queueKey)
      return reads()
    },
    replace: () => {
      current = {
        candidate: { ...prWatchCandidate(workspace, 12), branch: 'new-owner' },
        lastActionAt: ++now
      }
      schedulePRWatchEntry(queue, { prKey }, current.candidate, now + 1, false)
    }
  }
}

it.each(['success', 'exhaustion'] as const)('retires the terminal watch after %s', async (end) => {
  const { reads, queued, current, nextRead } = fixture()
  vi.mocked(fetchPRReviewObservations)
    .mockReset()
    .mockRejectedValue(new Error('GitHub read failed'))
  await reads()
  expect(queued()?.dueAt).toBe(start + 120_000)
  if (end === 'success') {
    vi.mocked(fetchPRReviewObservations).mockResolvedValueOnce(undefined)
    await nextRead(start + 120_000)
  } else {
    await nextRead(start + 1)
    expect(queued()?.dueAt).toBe(start + 120_000)
    await nextRead(start + 120_000)
    expect(queued()?.dueAt).toBe(start + 420_000)
    await nextRead(start + 420_000)
    expect(queued()?.dueAt).toBe(start + 1_020_000)
    await nextRead(start + 1_020_000)
  }
  expect(current()).toBeUndefined()
  expect(queued()).toBeUndefined()
})

async function exhaustFinalScanRetries({
  reads,
  queued,
  current,
  nextRead
}: ReturnType<typeof fixture>) {
  await reads()
  for (let retry = 0; retry < 3; retry++) {
    const dueAt = queued()?.dueAt
    if (dueAt === undefined) {
      throw new Error(`Expected retry ${retry + 1} to be scheduled`)
    }
    await nextRead(dueAt)
  }
  expect(current()).toBeUndefined()
  expect(queued()).toBeUndefined()
}

it('retries an unresolved workspace three times before retiring the terminal watch', async () => {
  await exhaustFinalScanRetries(fixture(async () => null))
})

it('retries a stopped WSL workspace without fetching GitHub reviews', async () => {
  const platform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    const fetch = vi.mocked(fetchPRReviewObservations).mockReset().mockResolvedValue(undefined)
    const scan = fixture(async () => ({
      ...workspace,
      checkoutPath: '\\\\wsl.localhost\\Ubuntu\\orca',
      wslDistro: 'Ubuntu'
    }))
    await exhaustFinalScanRetries(scan)
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
  }
})

function pauseScan() {
  const entered = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<void>()
  vi.mocked(fetchPRReviewObservations)
    .mockReset()
    .mockImplementationOnce(() => {
      entered.resolve()
      return pending.promise
    })
    .mockResolvedValue(undefined)
  return { entered: entered.promise, pending }
}

it('keeps a newly verified watch when an older terminal scan fails', async () => {
  const { reads, queued, replace } = fixture()
  const { entered, pending } = pauseScan()
  const finishing = reads()
  await entered
  replace()
  pending.reject(new Error('GitHub read failed'))
  await finishing
  expect(queued()?.candidate.branch).toBe('new-owner')
})

it('retains a queued read when a settled PR reopens during its scan', async () => {
  const { reads, queued, current } = fixture()
  const { entered, pending } = pauseScan()
  const finishing = reads()
  await entered
  const reopened = reads('open')
  pending.resolve()
  await Promise.all([finishing, reopened])
  expect(queued()?.candidate.branch).toBe('owner')
  expect(current()?.candidate.branch).toBe('owner')
})

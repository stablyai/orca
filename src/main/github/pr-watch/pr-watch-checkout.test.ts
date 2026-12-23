import { expect, it, vi } from 'vitest'
import type { PRRefreshOutcome } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { assemblePRRefreshFoundOutcome } from '../client/lookup/pr-refresh-outcome-assembly'
import * as refresh from '../pull-requests/refresh/pr-refresh-coordinator'
import { PRRefreshQueue } from '../pull-requests/refresh/pr-refresh-queue'
import { PRRefreshRetryState } from '../pull-requests/refresh/pr-refresh-retry-state'
import {
  PRWatchJobRunner,
  prWatchQueueKey,
  prWatchReadPlan,
  schedulePRWatchEntry
} from '../pull-requests/refresh/pr-refresh-watch-jobs'
import type { PRPendingActionRow } from './pr-pending-actions'
import * as headReads from './pr-head-check-read'
import { PRWatchService } from './pr-watch-service'
import type {
  PRWatchEffect,
  PRWatchEffectValues,
  PRWatchRead,
  PRWatchReadValues,
  PRWatchStorage
} from './pr-watch-storage'

vi.mock('../pull-requests/refresh/pr-refresh-coordinator', () => ({
  addPRRefreshOutcomeObserver: vi.fn(() => () => {}),
  cancelPRWatchRead: vi.fn(),
  enqueuePRRefresh: vi.fn(),
  schedulePRWatchRead: vi.fn(),
  setPRWatchJobHooks: vi.fn()
}))
vi.mock('./pr-push-remote-resolution', () => ({
  resolvePushRemote: async () => ({ host: 'github.com', owner: 'example', repo: 'orca' })
}))
const oldSha = 'a'.repeat(40)
const newSha = 'b'.repeat(40)
const time = 1_800_000_000_000
const job = { prKey: 'github.com/example/orca#12' }
const key = prWatchQueueKey(job)
const repo = { host: 'github.com', owner: 'example', repo: 'orca' }

function push(chatId: string, newSha: string, branch: string): PRPendingActionRow {
  return {
    chatId,
    anchor: { itemId: chatId, revision: 1 },
    obligations: [
      {
        kind: 'pushed',
        target: { branch },
        evidence: { newSha, remote: repo, remoteUrl: null }
      }
    ],
    finishedAt: time - 10_000,
    resolveDeadlineAt: time + 60_000,
    verifyDeadlineAt: time + 60_000,
    attempts: 0
  }
}

function read(fetchedAt: number, branch: string): PRRefreshOutcome {
  return {
    ...assemblePRRefreshFoundOutcome({
      data: {
        number: 12,
        title: 'PR',
        state: 'OPEN',
        url: 'https://github.com/example/orca/pull/12',
        updatedAt: '2026-01-01T00:00:00Z',
        mergeable: 'MERGEABLE',
        headRefOid: newSha,
        headRefName: branch,
        statusCheckRollup: [],
        checksUnavailable: true
      },
      dataRepo: repo,
      dataHeadRepo: repo,
      stack: undefined,
      mergeable: 'MERGEABLE',
      stackMergeMetadata: undefined,
      confirmedContainedHeadOid: null,
      headDivergedFromMergedPRAtOid: null,
      conflictSummary: undefined
    }),
    fetchedAt
  }
}

it('keeps using the latest verified checkout across late watch work', async () => {
  const releaseOldHead = Promise.withResolvers<string>()
  const resolveHead = vi
    .spyOn(headReads, 'resolvePRCommitSha')
    .mockReturnValue(releaseOldHead.promise)
  const rows = [
    push('old', oldSha, 'old'),
    push('new', newSha, 'new'),
    push('same-time', newSha, 'new')
  ]
  const settled: string[] = []
  const database: PRWatchStorage = {
    readOnly: false,
    isClosed: false,
    async read<O extends PRWatchRead>(op: O) {
      const value = op.kind === 'due' ? rows.splice(0) : op.kind === 'next' ? null : []
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: due and next return their fixture values, and the remaining reads in this scenario return arrays.
      return value as PRWatchReadValues[O['kind']]
    },
    async write<O extends PRWatchEffect>(op: O) {
      if (op.kind === 'settle' && op.verified.length) {
        settled.push(op.row.chatId)
      }
      const value =
        op.kind === 'active'
          ? new Map()
          : op.kind === 'head'
            ? { final: false, chatIds: [] }
            : undefined
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: active and head return their fixture values, and the remaining effects in this scenario return void.
      return value as PRWatchEffectValues[O['kind']]
    }
  }
  const queue = new PRRefreshQueue(() => {})
  const runner = new PRWatchJobRunner(queue, new PRRefreshRetryState(), { schedule: () => {} })
  vi.mocked(refresh.schedulePRWatchRead).mockImplementation((watch, candidate, dueAt, options) =>
    schedulePRWatchEntry(queue, watch, candidate, dueAt, options?.defer ?? false, options?.plan)
  )
  vi.mocked(refresh.setPRWatchJobHooks).mockImplementation((hooks) => runner.setHooks(hooks))
  const service = new PRWatchService({
    database,
    now: () => time,
    chatWorkspace: async (chatId) => ({
      repoId: 'repo',
      repoKind: 'git',
      repoPath: '/repo',
      checkoutPath: `/repo/${chatId}`,
      branch: 'feature',
      connectionId: null
    }),
    chatExists: () => true,
    openJournal: () => null,
    chatFence: () => null,
    logger: { warn: vi.fn() }
  })
  try {
    await service.start()
    await vi.waitFor(() => expect(refresh.enqueuePRRefresh).toHaveBeenCalledTimes(3))
    const candidate = vi.mocked(refresh.enqueuePRRefresh).mock.calls[0][0]
    const observe = vi.mocked(refresh.addPRRefreshOutcomeObserver).mock.calls[0][0]
    // Hold the superseded push at commit resolution while both direct matches settle.
    observe(candidate, read(time - 1, 'old'), [])
    await vi.waitFor(() => expect(resolveHead).toHaveBeenCalled())
    const latestRead = read(time, 'new')
    observe(candidate, latestRead, [])
    await vi.waitFor(() => expect(settled).toEqual(['new', 'same-time']))
    await new Promise<void>((resolve) => setImmediate(resolve))
    const current = queue.get(key)!
    const currentCandidate = current.candidate
    const expectedKey = 'pr-watch::/repo/same-time::feature>new#12'
    expect(currentCandidate.cacheKey, 'same-time renewal').toBe(expectedKey)

    const stale = { ...current, candidate }
    const staleRead = read(time - 1, 'old')
    const plan = prWatchReadPlan(latestRead)!
    schedulePRWatchEntry(queue, job, currentCandidate, time, false)
    schedulePRWatchEntry(queue, job, currentCandidate, time + 1, true, plan)

    observe(stale.candidate, staleRead, [])
    runner.afterOutcome(stale, staleRead)
    await new Promise<void>((resolve) => setImmediate(resolve))
    const next = queue.get(key)!
    expect.soft(next.candidate.cacheKey, 'next checkout after stale found').toBe(expectedKey)

    const failed = {
      kind: 'upstream-error',
      errorType: 'network',
      message: 'offline',
      fetchedAt: time
    } as const
    queue.delete(key)
    // A newer watch read is queued while the next provider request is in flight.
    schedulePRWatchEntry(queue, job, currentCandidate, time, false)
    schedulePRWatchEntry(queue, job, currentCandidate, time + 1, true, plan)
    vi.spyOn(Date, 'now').mockReturnValue(time)
    observe(next.candidate, failed, [])
    runner.afterOutcome(next, failed)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect
      .soft(queue.get(key)?.candidate.cacheKey, 'checkout after upstream failure')
      .toBe(expectedKey)
    expect(queue.get(key)?.dueAt).toBe(time + 1)
    expect(queue.get(key)?.watchPlan).toBe(plan)

    schedulePRWatchEntry(queue, job, currentCandidate, time + 1, true, plan)
    releaseOldHead.resolve(oldSha)
    await vi.waitFor(() => expect(settled).toContain('old'))
    expect.soft(queue.get(key)?.candidate.cacheKey, 'delayed settlement').toBe(expectedKey)
    expect.soft(queue.get(key)?.dueAt, 'delayed settlement due time').toBe(time + 1)
    expect.soft(queue.get(key)?.watchPlan, 'delayed settlement plan').toBe(plan)
  } finally {
    service.stop()
    vi.restoreAllMocks()
  }
})

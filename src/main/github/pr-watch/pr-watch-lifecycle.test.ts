import { expect, it, vi } from 'vitest'
import type { PRRefreshOutcome } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import * as refresh from '../pull-requests/refresh/pr-refresh-coordinator'
import { assemblePRRefreshFoundOutcome } from '../client/lookup/pr-refresh-outcome-assembly'
import { PRRefreshQueue } from '../pull-requests/refresh/pr-refresh-queue'
import {
  prWatchQueueKey,
  prWatchReadPlan,
  PRWatchJobRunner,
  schedulePRWatchEntry
} from '../pull-requests/refresh/pr-refresh-watch-jobs'
import { PRRefreshRetryState } from '../pull-requests/refresh/pr-refresh-retry-state'
import type { PRPendingActionResumeDeps, PRVerifiedAction } from './pr-pending-action-types'
import type { PRPendingActionRow } from './pr-pending-actions'
import { PRWatchService } from './pr-watch-service'
import type {
  PRWatchEffect,
  PRWatchEffectValues,
  PRWatchRead,
  PRWatchReadValues,
  PRWatchStorage
} from './pr-watch-storage'
import { prWatchCandidate, type PRWatchServiceDeps } from './pr-watch-types'

const resume = vi.hoisted(
  (): { settle: PRPendingActionResumeDeps['settle'] | null; verifyRead: () => Promise<void> } => ({
    settle: null,
    verifyRead: async () => {}
  })
)
vi.mock('./pr-pending-action-resume', () => ({
  PRPendingActionResume: class {
    constructor(deps: PRPendingActionResumeDeps) {
      resume.settle = deps.settle
    }
    verifyRead(): Promise<void> {
      return resume.verifyRead()
    }
    drain(): void {}
    clear(): void {}
  }
}))
vi.mock('../pull-requests/refresh/pr-refresh-coordinator', () => ({
  addPRRefreshOutcomeObserver: vi.fn(() => () => {}),
  setPRWatchJobHooks: vi.fn(),
  schedulePRWatchRead: vi.fn(),
  cancelPRWatchRead: vi.fn()
}))

const DAY = 24 * 60 * 60_000
const PR_KEY = 'github.com/example/orca#12'
const JOB = { prKey: PR_KEY }
const OLD_TIME = DAY
const NEW_TIME = DAY + 1_000
const REPO = { forgeHost: 'github.com', owner: 'example', repo: 'orca', number: 12 }
const HEAD = 'a'.repeat(40)

function workspace(branch: string) {
  return {
    repoId: 'orca',
    repoKind: 'git' as const,
    repoPath: '/repo',
    checkoutPath: `/repo/${branch}`,
    branch,
    connectionId: null
  }
}

function action(chatId: string, observedAt: number) {
  return {
    ...REPO,
    chatId,
    observedAt,
    headSha: HEAD,
    kind: 'pushed' as const,
    anchor: { itemId: 'push', revision: 1 }
  }
}

function verified(observedAt = NEW_TIME): PRVerifiedAction {
  return {
    action: action('new', observedAt),
    candidate: prWatchCandidate(workspace('new'), 12),
    movedAt: null
  }
}

const ROW: PRPendingActionRow = {
  chatId: 'new',
  anchor: { itemId: 'push', revision: 1 },
  obligations: [],
  finishedAt: NEW_TIME,
  resolveDeadlineAt: NEW_TIME,
  verifyDeadlineAt: NEW_TIME,
  attempts: 0
}

function fixture(
  hooks: {
    chatWorkspace?: PRWatchServiceDeps['chatWorkspace']
    afterWrite?: (operation: PRWatchEffect, ownership: string[]) => Promise<string[] | void>
  } = {}
) {
  const queue = new PRRefreshQueue(() => {})
  vi.mocked(refresh.schedulePRWatchRead).mockImplementation((job, candidate, due, options) =>
    schedulePRWatchEntry(queue, job, candidate, due, options?.defer ?? false, options?.plan)
  )
  vi.mocked(refresh.cancelPRWatchRead).mockImplementation((job) =>
    queue.delete(prWatchQueueKey(job))
  )

  let now = NEW_TIME
  let pendingCI = false
  let ownsPR = true
  const database: PRWatchStorage = {
    readOnly: false,
    isClosed: false,
    async read<O extends PRWatchRead>(op: O) {
      const result = op.kind === 'watch-chats' && ownsPR ? ['old'] : []
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture responds only to watch-chats, owed-chats, and heads.
      return result as PRWatchReadValues[O['kind']]
    },
    async write<O extends PRWatchEffect>(operation: O) {
      let result: PRWatchEffectValues[PRWatchEffect['kind']] = undefined
      switch (operation.kind) {
        case 'active':
          result = new Map([[PR_KEY, action('old', OLD_TIME)]])
          break
        case 'delete-chats':
          ownsPR = ownsPR && operation.chatIds.length === 0
          result = ownsPR ? [PR_KEY] : []
          break
        case 'settle':
          pendingCI = true
          ownsPR = true
          break
        case 'end':
          pendingCI = false
          break
        case 'head':
          result = { final: true, chatIds: [] }
          break
        case 'defer':
        case 'delete-head':
        case 'delete-moved':
        case 'delivered':
        case 'retire':
          break
      }
      const overridden = await hooks.afterWrite?.(operation, ownsPR ? [PR_KEY] : [])
      if (overridden) {
        result = overridden
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixtures return the worker's result for the selected operation.
      return result as PRWatchEffectValues[O['kind']]
    }
  }
  const service = new PRWatchService({
    database,
    now: () => now,
    chatWorkspace: hooks.chatWorkspace ?? (async () => workspace('old')),
    chatExists: () => now < NEW_TIME + 60_000,
    openJournal: () => null,
    chatFence: () => null,
    logger: { warn: vi.fn() }
  })
  const settle = (entries: PRVerifiedAction | PRVerifiedAction[] = verified()) => {
    if (!resume.settle) {
      throw new Error('The watch service did not install its settlement callback')
    }
    const list = Array.isArray(entries) ? entries : [entries]
    return resume.settle(
      ROW,
      list.map((_, index) => index),
      list
    )
  }
  const observe = (outcome: PRRefreshOutcome) => {
    const observer = vi.mocked(refresh.addPRRefreshOutcomeObserver).mock.lastCall?.[0]
    if (!observer) {
      throw new Error('The watch service did not register an outcome observer')
    }
    observer(prWatchCandidate(workspace('old'), 12), outcome, [])
    return finishTurn()
  }
  const isWatched = () => vi.mocked(refresh.setPRWatchJobHooks).mock.lastCall?.[0]?.isWatched(JOB)
  const setNow = (value: number) => {
    now = value
  }
  return {
    service,
    settle,
    observe,
    isWatched,
    queue,
    setNow,
    scheduled: () => queue.get(prWatchQueueKey(JOB))?.candidate.branch,
    pendingCI: () => pendingCI
  }
}

function finishTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

function foundRead(fetchedAt: number, state: 'OPEN' | 'CLOSED' = 'CLOSED'): PRRefreshOutcome {
  const outcome = assemblePRRefreshFoundOutcome({
    data: {
      number: 12,
      title: 'PR',
      state,
      url: 'https://github.com/example/orca/pull/12',
      updatedAt: '2026-01-01T00:00:00Z',
      mergeable: 'MERGEABLE',
      headRefOid: HEAD,
      statusCheckRollup: [],
      checksUnavailable: false
    },
    dataRepo: { host: REPO.forgeHost, owner: REPO.owner, repo: REPO.repo },
    dataHeadRepo: null,
    stack: undefined,
    mergeable: 'MERGEABLE',
    stackMergeMetadata: undefined,
    confirmedContainedHeadOid: null,
    headDivergedFromMergedPRAtOid: null,
    conflictSummary: undefined
  })
  outcome.fetchedAt = fetchedAt
  return outcome
}

it('keeps pending CI when the prior watch expires before the settlement reply', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const watch = fixture({
    async afterWrite(op) {
      if (op.kind === 'settle') {
        entered.resolve()
        await release.promise
      }
    }
  })
  await watch.service.start()
  watch.setNow(OLD_TIME + 14 * DAY)
  const settling = watch.settle(verified(OLD_TIME + 14 * DAY))
  await entered.promise
  try {
    expect(watch.isWatched()).toBe(false)
  } finally {
    release.resolve()
    await settling
  }
  expect(watch.scheduled()).toBe('new')
  expect(watch.pendingCI()).toBe(true)
})

it('keeps a verified watch registered during cleanup of the old owner', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const watch = fixture({
    async afterWrite(op, ownership) {
      if (op.kind === 'delete-chats' && op.chatIds.length > 0) {
        entered.resolve()
        await release.promise
        return ownership
      }
      return undefined
    }
  })
  await watch.service.start()
  watch.setNow(NEW_TIME + 60_000)
  void watch.observe(foundRead(OLD_TIME))
  await entered.promise
  const settling = watch.settle()
  await finishTurn()
  release.resolve()
  await settling
  await finishTurn()
  expect(watch.scheduled()).toBe('new')
  expect(watch.pendingCI()).toBe(true)
})

it('keeps pending checks when stale CI arrives before the newer worker settlement reply', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let headWritten = false
  const watch = fixture({
    async afterWrite(op) {
      if (op.kind === 'settle') {
        entered.resolve()
        await release.promise
      }
      if (op.kind === 'head') {
        headWritten = true
      }
    }
  })
  await watch.service.start()
  const settling = watch.settle()
  await entered.promise
  await watch.observe(foundRead(OLD_TIME))
  release.resolve()
  await settling
  await finishTurn()
  expect(headWritten).toBe(false)
  expect(watch.scheduled()).toBe('new')
  expect(watch.pendingCI()).toBe(true)
})

it('applies the read that verifies a push on a watched PR, but no read from before that push', async () => {
  const heads: number[] = []
  const watch = fixture({
    async afterWrite(op) {
      if (op.kind === 'head') {
        heads.push(op.read.observedAt)
      }
    }
  })
  await watch.service.start()
  await watch.settle()
  await watch.observe(foundRead(OLD_TIME))
  expect(watch.scheduled()).toBe('new')
  expect(watch.pendingCI()).toBe(true)
  const nextPush = NEW_TIME + 1_000
  watch.setNow(nextPush)
  resume.verifyRead = () => watch.settle(verified(nextPush))
  try {
    await watch.observe(foundRead(nextPush))
  } finally {
    resume.verifyRead = async () => {}
  }
  expect(heads).toEqual([nextPush])
})

function actionFor(chatId: string, observedAt: number): PRVerifiedAction['action'] {
  return { ...action(chatId, observedAt), chatId }
}

function verifiedOn(branch: string, observedAt: number): PRVerifiedAction {
  return {
    action: actionFor(branch, observedAt),
    candidate: prWatchCandidate(workspace(branch), 12),
    movedAt: null
  }
}

it('keeps a renewed watch on its newer checkout and plan when an older action settles later', async () => {
  const watch = fixture()
  await watch.service.start()
  await watch.settle(verifiedOn('first', OLD_TIME))
  watch.setNow(NEW_TIME)
  await watch.settle(verifiedOn('a', NEW_TIME))
  await watch.settle(verifiedOn('second', NEW_TIME))
  expect(watch.scheduled()).toBe('second')
  await watch.observe(foundRead(NEW_TIME, 'OPEN'))
  const deferred = watch.queue.get(prWatchQueueKey(JOB))!
  expect(deferred.candidate.branch).toBe('second')
  expect(deferred.dueAt).toBe(NEW_TIME + 120_000)
  expect(deferred.watchPlan).toMatchObject({ kind: 'read', at: NEW_TIME })
  const dueAt = deferred.dueAt
  const plan = deferred.watchPlan
  watch.setNow(NEW_TIME + 5_000)
  await watch.settle(verifiedOn('stale', OLD_TIME))
  await watch.observe(foundRead(OLD_TIME))
  expect(watch.scheduled()).toBe('second')
  expect(watch.queue.get(prWatchQueueKey(JOB))?.dueAt).toBe(dueAt)
  expect(watch.queue.get(prWatchQueueKey(JOB))?.watchPlan).toEqual(plan)
})

it('lets a fresh push after a clock rollback take over the watch', async () => {
  const watch = fixture()
  await watch.service.start()
  const beforeRollback = NEW_TIME + 60_000
  watch.setNow(beforeRollback)
  await watch.settle(verifiedOn('a', beforeRollback))
  expect(watch.scheduled()).toBe('a')
  const rolledBack = beforeRollback - 60_000
  watch.setNow(rolledBack)
  await watch.settle(verifiedOn('b', rolledBack))
  expect(watch.scheduled()).toBe('b')
  expect(watch.queue.get(prWatchQueueKey(JOB))?.dueAt).toBe(rolledBack)
  watch.setNow(beforeRollback + 1_000)
  await watch.settle(verifiedOn('c', rolledBack + 1_000))
  expect(watch.scheduled()).toBe('c')
  watch.setNow(beforeRollback + 5_000)
  await watch.settle(verifiedOn('older', rolledBack + 500))
  expect(watch.scheduled()).toBe('c')
})

function queuedEarlierReadSurvives(outcome: PRRefreshOutcome): void {
  const queue = new PRRefreshQueue(() => {})
  const job = { prKey: PR_KEY }
  const runner = new PRWatchJobRunner(queue, new PRRefreshRetryState(), { schedule: vi.fn() })
  runner.setHooks({ isWatched: () => true, readHeadChecks: async () => null })
  schedulePRWatchEntry(queue, job, prWatchCandidate(workspace('old'), 12), NEW_TIME, false)
  const entry = queue.get(prWatchQueueKey(job))!
  queue.delete(entry.key)
  const plan = prWatchReadPlan(foundRead(NEW_TIME, 'OPEN'))!
  const dueAt = NEW_TIME + 300_000
  schedulePRWatchEntry(queue, job, prWatchCandidate(workspace('new'), 12), dueAt, false, plan)
  runner.afterOutcome(entry, outcome)
  const queued = queue.get(prWatchQueueKey(job))
  expect(queued?.candidate.branch).toBe('new')
  expect(queued?.dueAt).toBe(dueAt)
  expect(queued?.watchPlan).toEqual(plan)
}

it('keeps a queued newer checkout and plan when an earlier read finds the PR', () => {
  queuedEarlierReadSurvives(foundRead(NEW_TIME, 'OPEN'))
})

it('keeps a queued newer checkout and plan when an earlier read fails upstream', () => {
  queuedEarlierReadSurvives({
    kind: 'upstream-error',
    errorType: 'unknown',
    message: 'failed',
    fetchedAt: NEW_TIME
  })
})

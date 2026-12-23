import { expect, it, vi } from 'vitest'
import type { PRRefreshOutcome } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import * as refresh from '../pull-requests/refresh/pr-refresh-coordinator'
import { assemblePRRefreshFoundOutcome } from '../client/lookup/pr-refresh-outcome-assembly'
import { PRRefreshQueue } from '../pull-requests/refresh/pr-refresh-queue'
import {
  prWatchQueueKey,
  schedulePRWatchEntry,
  type PRWatchPlan
} from '../pull-requests/refresh/pr-refresh-watch-jobs'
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

function verified(observedAt = NEW_TIME, checkout = 'new'): PRVerifiedAction {
  return {
    action: action(checkout, observedAt),
    candidate: prWatchCandidate(workspace(checkout), 12),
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
  const settle = (entry = verified()) => {
    if (!resume.settle) {
      throw new Error('The watch service did not install its settlement callback')
    }
    return resume.settle(ROW, [0], [entry])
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
  return {
    service,
    settle,
    observe,
    isWatched,
    scheduled: () => queue.get(prWatchQueueKey(JOB))?.candidate.branch,
    queuedWatch: () => queue.get(prWatchQueueKey(JOB)),
    pendingCI: () => pendingCI,
    setNow: (value: number) => {
      now = value
    }
  }
}

function finishTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

function closedRead(fetchedAt: number): PRRefreshOutcome {
  const outcome = assemblePRRefreshFoundOutcome({
    data: {
      number: 12,
      title: 'PR',
      state: 'CLOSED',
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

it('keeps a verified watch registered during startup workspace resolution', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const watch = fixture({
    chatWorkspace: async () => {
      entered.resolve()
      await release.promise
      return workspace('old')
    }
  })
  const started = watch.service.start()
  await entered.promise
  try {
    await watch.settle()
  } finally {
    release.resolve()
    await started
  }
  expect(watch.scheduled()).toBe('new')
  watch.setNow(OLD_TIME + 14 * DAY)
  expect(watch.isWatched()).toBe(true)
})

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
  void watch.observe(closedRead(OLD_TIME))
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
  await watch.observe(closedRead(OLD_TIME))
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
  await watch.observe(closedRead(OLD_TIME))
  expect(watch.scheduled()).toBe('new')
  expect(watch.pendingCI()).toBe(true)
  const nextPush = NEW_TIME + 1_000
  watch.setNow(nextPush)
  resume.verifyRead = () => watch.settle(verified(nextPush))
  try {
    await watch.observe(closedRead(nextPush))
  } finally {
    resume.verifyRead = async () => {}
  }
  expect(heads).toEqual([nextPush])
})

it('keeps the latest checkout and cadence plan when an older action settles', async () => {
  const watch = fixture()
  await watch.service.start()
  try {
    await watch.settle(verified(NEW_TIME, 'first'))
    expect(watch.scheduled()).toBe('first')
    const latest = verified(NEW_TIME, 'second')
    await watch.settle(latest)
    expect(watch.scheduled()).toBe('second')

    const dueAt = NEW_TIME + 60_000
    const plan: PRWatchPlan = {
      kind: 'read',
      at: NEW_TIME,
      pr: { state: 'open', checksStatus: 'pending', hasReview: true, selected: false }
    }
    refresh.schedulePRWatchRead(JOB, latest.candidate, dueAt, { defer: true, plan })
    await watch.settle(verified(OLD_TIME, 'old'))

    expect(watch.queuedWatch()).toMatchObject({
      candidate: latest.candidate,
      dueAt,
      watchPlan: plan
    })
  } finally {
    watch.service.stop()
  }
})

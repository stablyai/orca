import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { runJournalTransaction } from '../../native-chat/agent-session-journal/database/journal-database'
import SyncDatabase from '../../sqlite/sync-database'
import { applyPRWatchStorage, readPRWatchStorage } from './pr-watch-storage'
import { ensurePRWatchTables } from './pr-watch-tables'
import * as githubRepositories from '../repositories/github-api-repository'
import { recordPRChatAction } from './pr-head-evaluation'
import { PRWatchService } from './pr-watch-service'
import type {
  PRWatchEffect,
  PRWatchEffectValues,
  PRWatchRead,
  PRWatchReadValues,
  PRWatchStorage
} from './pr-watch-storage'
import * as refresh from '../pull-requests/refresh/pr-refresh-coordinator'
import { PRRefreshQueue } from '../pull-requests/refresh/pr-refresh-queue'
import {
  prWatchQueueKey,
  schedulePRWatchEntry
} from '../pull-requests/refresh/pr-refresh-watch-jobs'
import type {
  GitHubPRRefreshCandidate,
  PRRefreshOutcome
} from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))

vi.mock('../repositories/github-api-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof githubRepositories>()),
  resolveGitHubApiRepositoryCandidates: vi.fn()
}))

vi.mock('../pull-requests/refresh/pr-refresh-coordinator', () => ({
  enqueuePRRefresh: vi.fn(),
  addPRRefreshOutcomeObserver: vi.fn(),
  setPRWatchJobHooks: vi.fn(),
  schedulePRWatchRead: vi.fn(),
  cancelPRWatchRead: vi.fn()
}))

const postedAt = '2026-01-02T00:00:00Z'
const postTime = Date.parse(postedAt)

function post(id: string) {
  return {
    id,
    url: `https://github.com/example/orca/pull/12#${id}`,
    postedAt,
    viewerDidAuthor: false,
    author: { __typename: 'Bot', login: 'review-bot' }
  }
}

function page<T>(nodes: T[], endCursor: string | null = null) {
  return { nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } }
}

const emptyScan = {
  stdout: JSON.stringify({
    data: {
      repository: {
        pullRequest: { comments: page([]), reviews: page([]), reviewThreads: page([]) }
      }
    }
  }),
  stderr: ''
}

async function withSettledWatch(
  run: (fixture: {
    db: SyncDatabase
    database: PRWatchStorage
    queue: PRRefreshQueue
    queueKey: string
    prKey: string
    reads: (outcome: PRRefreshOutcome, candidate?: GitHubPRRefreshCandidate) => void
    outcome: Extract<PRRefreshOutcome, { kind: 'found' }>
    setNow: (time: number) => void
  }) => Promise<void>,
  prepare?: (db: SyncDatabase) => void
): Promise<void> {
  const queue = new PRRefreshQueue(() => {})
  vi.mocked(refresh.schedulePRWatchRead).mockImplementation((job, candidate, dueAt, options) => {
    schedulePRWatchEntry(queue, job, candidate, dueAt, options?.defer ?? false, options?.plan)
  })
  vi.mocked(refresh.cancelPRWatchRead).mockImplementation((job) =>
    queue.delete(prWatchQueueKey(job))
  )
  let observe: Parameters<typeof refresh.addPRRefreshOutcomeObserver>[0] | undefined
  vi.mocked(refresh.addPRRefreshOutcomeObserver).mockImplementation((callback) => {
    observe = callback
    return () => {
      observe = undefined
    }
  })
  const db = new SyncDatabase(':memory:')
  const database: PRWatchStorage = {
    readOnly: false,
    isClosed: false,
    async read<O extends PRWatchRead>(operation: O): Promise<PRWatchReadValues[O['kind']]> {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: use the worker's dispatcher for this exact operation.
      return readPRWatchStorage(db, operation) as PRWatchReadValues[O['kind']]
    },
    async write<O extends PRWatchEffect>(operation: O): Promise<PRWatchEffectValues[O['kind']]> {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: use the worker's dispatcher for this exact operation.
      const result = runJournalTransaction(db, () =>
        applyPRWatchStorage(db, operation)
      ) as PRWatchEffectValues[O['kind']]
      return result
    }
  }
  let now = postTime
  const service = new PRWatchService({
    database,
    chatWorkspace: async (chatId) => ({
      repoId: 'orca',
      repoKind: 'git',
      repoPath: process.cwd(),
      checkoutPath: join(process.cwd(), chatId),
      branch: chatId,
      connectionId: null
    }),
    chatExists: () => true,
    openJournal: () => null,
    chatFence: () => null,
    logger: { warn: () => {} },
    now: () => now
  })
  const headSha = 'a'.repeat(40)
  const prKey = 'github.example.test/example/orca#12'
  const queueKey = prWatchQueueKey({ prKey })
  const outcome: Extract<PRRefreshOutcome, { kind: 'found' }> = {
    kind: 'found',
    fetchedAt: postTime,
    pr: {
      number: 12,
      title: 'Review watch',
      state: 'merged',
      url: 'https://github.example.test/example/orca/pull/12',
      updatedAt: postedAt,
      mergeable: 'MERGEABLE',
      checksStatus: 'success',
      checksFinal: true,
      headSha,
      prRepo: { host: 'github.example.test', owner: 'example', repo: 'orca' }
    }
  }
  try {
    ensurePRWatchTables(db)
    runJournalTransaction(db, () =>
      recordPRChatAction(db, {
        chatId: 'owner-chat',
        anchor: { itemId: 'push', revision: 1 },
        forgeHost: 'github.example.test',
        owner: 'example',
        repo: 'orca',
        number: 12,
        kind: 'pushed',
        headSha,
        observedAt: now
      })
    )
    prepare?.(db)
    await service.start()
    const initial = queue.get(queueKey)
    if (!initial || !observe) {
      throw new Error('Expected a watch for the saved owning chat')
    }
    const read = observe
    await run({
      db,
      database,
      queue,
      queueKey,
      prKey,
      reads: (result, candidate = initial.candidate) => read(candidate, result, []),
      outcome,
      setNow: (time) => {
        now = time
      }
    })
  } finally {
    service.stop()
    db.close()
  }
}

it('requeues a settled watch after a failed scan and ends it after a successful empty scan', async () => {
  vi.mocked(ghExecFileAsync)
    .mockRejectedValueOnce(new Error('GitHub read timed out'))
    .mockResolvedValueOnce(emptyScan)
  await withSettledWatch(async ({ db, queue, queueKey, prKey, reads, outcome, setNow }) => {
    queue.delete(queueKey)
    reads(outcome)
    await vi.waitFor(() => expect(queue.get(queueKey)?.dueAt).toBe(postTime + 120_000))
    expect(readPRWatchStorage(db, { kind: 'heads', prKey })).toHaveLength(1)

    const retryAt = postTime + 120_000
    setNow(retryAt)
    queue.delete(queueKey)
    reads({ ...outcome, fetchedAt: retryAt })
    await vi.waitFor(() => expect(readPRWatchStorage(db, { kind: 'heads', prKey })).toEqual([]))
    expect(queue.get(queueKey)).toBeUndefined()
  })
})

it('keeps a newly verified watch and its pending CI work when an older final scan finishes', async () => {
  const verification = Promise.withResolvers<{
    candidates: (typeof repository)[]
    headRepo: null
  }>()
  vi.mocked(githubRepositories.resolveGitHubApiRepositoryCandidates).mockReturnValueOnce(
    verification.promise
  )
  const scanStarted = Promise.withResolvers<void>()
  const scan = Promise.withResolvers<typeof emptyScan>()
  vi.mocked(ghExecFileAsync).mockImplementationOnce(() => {
    scanStarted.resolve()
    return scan.promise
  })
  const followUp = Promise.withResolvers<void>()
  vi.mocked(ghExecFileAsync).mockImplementationOnce(() => {
    followUp.resolve()
    return Promise.resolve(emptyScan)
  })

  await withSettledWatch(async ({ db, queue, queueKey, prKey, reads, outcome, setNow }) => {
    queue.delete(queueKey)
    reads(outcome)
    await scanStarted.promise

    setNow(postTime + 1)
    verification.resolve({ candidates: [repository], headRepo: null })
    await vi.waitFor(() => expect(queue.get(queueKey)?.candidate.branch).toBe('new-owner'))

    scan.resolve({
      ...emptyScan,
      stdout: JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              comments: page([
                {
                  ...post('comment'),
                  url: 'https://github.example.test/example/orca/pull/12#issuecomment-123'
                }
              ]),
              reviews: page([]),
              reviewThreads: page([])
            }
          }
        }
      })
    })
    await vi.waitFor(() =>
      expect(readPRWatchStorage(db, { kind: 'owed-chats' })).toEqual(['owner-chat'])
    )
    expect(queue.get(queueKey)?.candidate.branch).toBe('new-owner')
    expect(readPRWatchStorage(db, { kind: 'heads', prKey })).toHaveLength(1)

    const replacement = queue.get(queueKey)
    queue.delete(queueKey)
    reads({ ...outcome, fetchedAt: postTime + 1 }, replacement?.candidate)
    await followUp.promise
    await vi.waitFor(() => expect(readPRWatchStorage(db, { kind: 'heads', prKey })).toEqual([]))
  }, seedReplacementAction)
})

it('retains the queued read when a settled PR reopens during its scan', async () => {
  const started = Promise.withResolvers<void>()
  const scan = Promise.withResolvers<typeof emptyScan>()
  vi.mocked(ghExecFileAsync).mockImplementationOnce(() => {
    started.resolve()
    return scan.promise
  })

  await withSettledWatch(
    async ({ database, db, queue, queueKey, prKey, reads, outcome, setNow }) => {
      queue.delete(queueKey)
      reads(outcome)
      await started.promise

      try {
        setNow(postTime + 1)
        reads({ ...outcome, fetchedAt: postTime + 1, pr: { ...outcome.pr, state: 'open' } })
        await vi.waitFor(() => expect(queue.get(queueKey)?.dueAt).toBeGreaterThan(postTime + 1))
        scan.resolve({
          ...emptyScan,
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  comments: page([post('late-page')]),
                  reviews: page([]),
                  reviewThreads: page([])
                }
              }
            }
          })
        })
        await vi.waitFor(async () =>
          expect(await database.read({ kind: 'owed-chats' })).toContain('owner-chat')
        )
        expect(queue.get(queueKey)).toBeDefined()
        expect(readPRWatchStorage(db, { kind: 'heads', prKey })).toHaveLength(1)
      } finally {
        scan.resolve(emptyScan)
      }
    }
  )
})

const repository = { host: 'github.example.test', owner: 'example', repo: 'orca' }

function seedReplacementAction(
  db: SyncDatabase,
  obligations: readonly unknown[] = [
    {
      kind: 'opened',
      target: {
        forgeHost: repository.host,
        owner: repository.owner,
        repo: repository.repo,
        number: 12
      }
    }
  ]
): void {
  db.prepare(`INSERT INTO pr_pending_actions (chat_id, anchor_item_id, anchor_revision,
    evidence_json, finished_at, resolve_deadline_at, verify_deadline_at, next_attempt_at, attempts)
    VALUES (?, ?, 1, ?, ?, ?, ?, ?, 0)`).run(
    'new-owner',
    'create',
    JSON.stringify(obligations),
    postTime + 1,
    postTime + 60_000,
    postTime + 60_000,
    postTime
  )
}

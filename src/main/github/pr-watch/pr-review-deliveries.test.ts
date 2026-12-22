import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { runJournalTransaction } from '../../native-chat/agent-session-journal/database/journal-database'
import SyncDatabase from '../../sqlite/sync-database'
import { readPRReviewObservations, type PRReviewObservation } from './pr-review-observations'
import { applyPRWatchStorage, readPRWatchStorage } from './pr-watch-storage'
import { ensurePRWatchTables, insertPRChatAction } from './pr-watch-tables'
import * as githubRepositories from '../repositories/github-api-repository'
import { recordPRChatAction } from './pr-head-evaluation'
import { deliverPendingPullRequestEvents } from './pr-event-delivery'
import { PRWatchService } from './pr-watch-service'
import { resolvePushRemote } from './pr-push-remote-resolution'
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

vi.mock('./pr-push-remote-resolution', () => ({ resolvePushRemote: vi.fn() }))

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

async function collectObservations(read: Parameters<typeof readPRReviewObservations>[0]) {
  const posts: PRReviewObservation[] = []
  await readPRReviewObservations(read, async (page) => {
    posts.push(...page)
  })
  return posts
}

it('observes published bot posts including paginated replies in unresolved threads', async () => {
  const posts = await collectObservations(async (_query, variables) => {
    if (variables?.threadId === 'open-thread') {
      return JSON.stringify({
        data: {
          node: {
            id: 'open-thread',
            isResolved: false,
            comments: page([post('inline-root'), post('inline-reply')])
          }
        }
      })
    }
    return JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            comments: page([
              post('comment'),
              { ...post('self'), viewerDidAuthor: true },
              { ...post('human'), author: { __typename: 'User', login: 'human' } }
            ]),
            reviews: page([post('review'), { ...post('draft'), postedAt: null }]),
            reviewThreads: page([
              {
                id: 'open-thread',
                isResolved: false,
                comments: page([post('inline-root')], 'page-2')
              },
              { id: 'resolved-thread', isResolved: true, comments: page([post('resolved')]) }
            ])
          }
        }
      }
    })
  })
  expect(posts.map(({ kind, id }) => [kind, id])).toEqual([
    ['comment', 'comment'],
    ['review', 'review'],
    ['inline comment', 'inline-root'],
    ['inline comment', 'inline-reply']
  ])
})

it('preserves an eligible post when a later conversation page fails', async () => {
  const pageOne = JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          comments: page([post('first-page')], 'older'),
          reviews: page([]),
          reviewThreads: page([
            { id: 'complete-thread', isResolved: false, comments: page([post('inline')]) }
          ])
        }
      }
    }
  })
  const accepted: string[] = []
  const read = async (_query: string, variables?: Record<string, string>) => {
    if (variables?.cursor) {
      throw new Error('page unavailable')
    }
    return pageOne
  }
  await expect(
    readPRReviewObservations(read, async (posts) => {
      accepted.push(...posts.map(({ id }) => id))
    })
  ).rejects.toBeInstanceOf(Error)
  expect(accepted).toEqual(['first-page', 'inline'])
})

it('keeps one outbox entry per owning chat after editing a post and reopening the database', async () => {
  const prKey = 'github.com/example/orca#12'
  const readComment = (body: string, lastEditedAt: string | null) =>
    collectObservations(async () =>
      JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              comments: page([
                {
                  ...post('comment-id'),
                  url: 'https://github.com/example/orca/pull/12#issuecomment-123',
                  body,
                  lastEditedAt
                }
              ]),
              reviews: page([]),
              reviewThreads: page([])
            }
          }
        }
      })
    )
  const observation = {
    kind: 'review-posts' as const,
    prKey,
    chatIds: ['owner-chat', 'later-chat'],
    posts: await readComment('Original comment', null)
  }
  const edited = {
    ...observation,
    posts: await readComment('Edited comment', '2026-01-03T00:00:00Z')
  }
  const root = mkdtempSync(join(tmpdir(), 'orca-pr-review-outbox-'))
  const path = join(root, 'journal.sqlite')
  const oldest = { kind: 'oldest-delivery' as const, chatId: 'owner-chat' }
  try {
    const first = new SyncDatabase(path)
    try {
      ensurePRWatchTables(first)
      for (const [chatId, observedAt, number] of [
        ['owner-chat', postTime - 1, 12],
        ['later-chat', postTime + 1, 12],
        ['unverified-chat', postTime - 1, 12],
        ['other-pr', postTime - 1, 13]
      ] as const) {
        insertPRChatAction(first, {
          chatId,
          anchor: { itemId: 'push', revision: 1 },
          forgeHost: 'github.com',
          owner: 'example',
          repo: 'orca',
          number,
          kind: 'pushed',
          headSha: null,
          observedAt
        })
      }
      expect(runJournalTransaction(first, () => applyPRWatchStorage(first, observation))).toEqual([
        'owner-chat'
      ])
    } finally {
      first.close()
    }
    const reopened = new SyncDatabase(path)
    try {
      expect(readPRWatchStorage(reopened, { kind: 'owed-chats' })).toEqual(['owner-chat'])
      const entry = readPRWatchStorage(reopened, oldest)
      expect(entry).toMatchObject({
        verdict: 'review-post',
        postId: 'comment-id',
        text: 'New comment by review-bot on orca#12.\nhttps://github.com/example/orca/pull/12#issuecomment-123'
      })
      if (!entry || typeof entry !== 'object' || !('eventId' in entry)) {
        throw new Error('Expected a saved review outbox entry')
      }
      runJournalTransaction(reopened, () =>
        applyPRWatchStorage(reopened, {
          kind: 'delivered',
          chatId: 'owner-chat',
          eventId: entry.eventId,
          itemId: 'journal-item',
          reviewPost: true
        })
      )
      expect(runJournalTransaction(reopened, () => applyPRWatchStorage(reopened, edited))).toEqual(
        []
      )
      expect(readPRWatchStorage(reopened, oldest)).toBeNull()
      expect(readPRWatchStorage(reopened, { kind: 'owed-chats' })).toEqual([])
      reopened.prepare('DELETE FROM pr_chat_actions WHERE chat_id = ?').run('owner-chat')
      expect(readPRWatchStorage(reopened, { kind: 'watch-chats' })).toContain('owner-chat')
      runJournalTransaction(reopened, () =>
        applyPRWatchStorage(reopened, { kind: 'delete-chats', chatIds: ['owner-chat'] })
      )
      expect(readPRWatchStorage(reopened, { kind: 'watch-chats' })).not.toContain('owner-chat')
    } finally {
      reopened.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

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
  prepare?: (db: SyncDatabase) => void,
  afterSettlement?: () => Promise<void>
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
      if (operation.kind === 'settle' && afterSettlement) {
        await afterSettlement()
      }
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

it('delivers to an older owner when a newer chat action keeps the PR watched', async () => {
  vi.mocked(ghExecFileAsync).mockResolvedValueOnce({
    ...emptyScan,
    stdout: JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            comments: page([post('latest')]),
            reviews: page([]),
            reviewThreads: page([])
          }
        }
      }
    })
  })
  await withSettledWatch(
    async ({ db, reads, outcome }) => {
      reads(outcome)
      await vi.waitFor(() =>
        expect(
          readPRWatchStorage(db, { kind: 'oldest-delivery', chatId: 'older-owner' })
        ).toMatchObject({ postId: 'latest' })
      )
    },
    (db) => {
      runJournalTransaction(db, () =>
        insertPRChatAction(db, {
          chatId: 'older-owner',
          anchor: { itemId: 'opened', revision: 1 },
          forgeHost: repository.host,
          owner: repository.owner,
          repo: repository.repo,
          number: 12,
          kind: 'opened',
          headSha: null,
          observedAt: postTime - 15 * 24 * 60 * 60_000
        })
      )
    }
  )
})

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

it('retires an expired watch when its detached terminal scan returns', async () => {
  const started = Promise.withResolvers<void>()
  const scan = Promise.withResolvers<typeof emptyScan>()
  vi.mocked(ghExecFileAsync).mockImplementationOnce(() => {
    started.resolve()
    return scan.promise
  })
  await withSettledWatch(async ({ db, queue, queueKey, prKey, reads, outcome, setNow }) => {
    queue.delete(queueKey)
    reads(outcome)
    await started.promise
    setNow(postTime + 14 * 24 * 60 * 60_000)
    scan.resolve(emptyScan)
    await vi.waitFor(() => expect(readPRWatchStorage(db, { kind: 'heads', prKey })).toEqual([]))
  })
})

it('keeps pending CI work when the previous watch expires during action settlement', async () => {
  const settled = Promise.withResolvers<void>()
  const workerReply = Promise.withResolvers<void>()
  vi.mocked(githubRepositories.resolveGitHubApiRepositoryCandidates).mockResolvedValueOnce({
    candidates: [repository],
    headRepo: null
  })

  await withSettledWatch(
    async ({ db, queue, queueKey, prKey, setNow }) => {
      await settled.promise
      const hooks = vi.mocked(refresh.setPRWatchJobHooks).mock.lastCall?.[0]
      setNow(postTime + 14 * 24 * 60 * 60_000)
      expect(hooks?.isWatched({ prKey })).toBe(false)
      workerReply.resolve()

      await vi.waitFor(() => expect(queue.get(queueKey)?.candidate.branch).toBe('new-owner'))
      expect(hooks?.isWatched({ prKey })).toBe(true)
      expect(readPRWatchStorage(db, { kind: 'heads', prKey })).toHaveLength(1)
    },
    seedReplacementAction,
    () => {
      settled.resolve()
      return workerReply.promise
    }
  )
})

it('releases chat open and hands pending notices to a reopened journal', async () => {
  await withSettledWatch(async ({ database, prKey }) => {
    await database.write({
      kind: 'review-posts',
      prKey,
      chatIds: ['owner-chat'],
      posts: [
        {
          id: 'saved',
          kind: 'comment',
          author: 'review-bot',
          url: 'https://github.example.test/example/orca/pull/12#issuecomment-123',
          postedAt: postTime
        }
      ]
    })
    const appended = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const input: Parameters<typeof deliverPendingPullRequestEvents>[0] = {
      database,
      sessionId: 'owner-chat',
      fence: 1,
      journal: {
        reads: {
          newestTurn: vi.fn(async () => null),
          pendingSubmissions: vi.fn(async () => []),
          hasRecordedItem: vi.fn(async () => false)
        },
        appendItem: vi.fn(async () => {
          appended.resolve()
          await release.promise
          throw new Error('fixture ended')
        })
      }
    }

    const opened = deliverPendingPullRequestEvents({ ...input, openLogger: { warn: vi.fn() } })
    let openReturned = false
    void opened.then(() => {
      openReturned = true
    })
    try {
      await appended.promise
      await vi.waitFor(() => expect(openReturned).toBe(true))
      const reopened = deliverPendingPullRequestEvents({
        ...input,
        fence: 2,
        journal: {
          ...input.journal,
          appendItem: async (_identity, _body, _options, admission) => {
            const staged = await admission?.stage?.({ savedAt: postTime })
            for (const effect of staged?.effects ?? []) {
              if (effect.kind === 'pr-watch') {
                await database.write(effect.operation)
              }
            }
            return { cursor: { epoch: 'fixture', sequence: 1 }, itemId: 'saved', revision: 1 }
          }
        }
      })
      release.resolve()
      await reopened
      expect(await database.read({ kind: 'has-delivery', chatId: 'owner-chat' })).toBe(false)
    } finally {
      release.resolve()
    }
  })
})

it('verifies a push result while an earlier review scan is paused', async () => {
  const started = Promise.withResolvers<void>()
  const scan = Promise.withResolvers<typeof emptyScan>()
  const lookup = Promise.withResolvers<void>()
  vi.mocked(ghExecFileAsync).mockImplementationOnce(() => {
    started.resolve()
    return scan.promise
  })
  vi.mocked(refresh.enqueuePRRefresh).mockImplementationOnce(() => lookup.resolve())
  vi.mocked(resolvePushRemote).mockResolvedValueOnce(repository)

  await withSettledWatch(
    async ({ db, queue, queueKey, reads, outcome, prKey, setNow }) => {
      try {
        await lookup.promise
        queue.delete(queueKey)
        reads(outcome)
        await started.promise

        setNow(postTime + 1)
        reads({
          ...outcome,
          fetchedAt: postTime + 1,
          pr: { ...outcome.pr, headRefName: 'work', headRepo: repository }
        })
        await vi.waitFor(() =>
          expect(
            readPRWatchStorage(db, {
              kind: 'review-owners',
              prKey
            })
          ).toContain('new-owner')
        )
      } finally {
        scan.resolve(emptyScan)
      }
    },
    (db) =>
      seedReplacementAction(db, [
        {
          kind: 'pushed',
          target: { branch: 'work' },
          evidence: { remoteDisplay: 'origin', newSha: 'a'.repeat(7) }
        }
      ])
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

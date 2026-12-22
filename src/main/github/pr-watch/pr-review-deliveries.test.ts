import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { parsePullRequestBotPost } from '../../../shared/native-chat/transcript/notices/native-chat-pull-request-bot-post'
import { runJournalTransaction } from '../../native-chat/agent-session-journal/database/journal-database'
import SyncDatabase from '../../sqlite/sync-database'
import { readPRReviewObservations } from './pr-review-observations'
import { applyPRWatchStorage, readPRWatchStorage } from './pr-watch-storage'
import { ensurePRWatchTables, insertPRChatAction } from './pr-watch-tables'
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

it('observes published bot posts including paginated replies in unresolved threads', async () => {
  const posts = await readPRReviewObservations(async (_query, variables) => {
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

it('keeps one outbox entry per owning chat after editing a post and reopening the database', async () => {
  const prKey = 'github.com/example/orca#12'
  const readComment = (body: string, lastEditedAt: string | null) =>
    readPRReviewObservations(async () =>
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
    } finally {
      reopened.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.each([
  { kind: 'comment', fragment: 'issuecomment-123' },
  { kind: 'review', fragment: 'pullrequestreview-123' },
  { kind: 'inline comment', fragment: 'discussion_r123' }
])('links a $kind only to the identified PR and post type', ({ kind, fragment }) => {
  const itemId = agentJournalItemKey({
    provider: 'orca',
    clientMessageId: 'pr-review:github.com/example/orca#12:comment-id'
  })
  const href = `https://github.com/example/orca/pull/12#${fragment}`
  const text = `New ${kind} by review-bot[bot] on orca#12.\n${href}`
  expect(parsePullRequestBotPost(text, itemId)).toEqual({
    kind,
    author: 'review-bot[bot]',
    pr: 'orca#12',
    href
  })
  expect(parsePullRequestBotPost(text.replace('github.com/', 'example.com/'), itemId)).toBeNull()
  expect(parsePullRequestBotPost(text.replace('/pull/12', '/pull/13'), itemId)).toBeNull()
  expect(parsePullRequestBotPost(text.replace(fragment, 'conversation'), itemId)).toBeNull()
  expect(parsePullRequestBotPost(text.replace(`#${fragment}`, ''), itemId)).toBeNull()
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
    queue: PRRefreshQueue
    queueKey: string
    prKey: string
    reads: (outcome: PRRefreshOutcome, candidate?: GitHubPRRefreshCandidate) => void
    outcome: PRRefreshOutcome
    setNow: (time: number) => void
  }) => Promise<void>,
  prepare?: (db: SyncDatabase) => void,
  afterSettlement?: () => Promise<void>
): Promise<void> {
  const queue = new PRRefreshQueue(() => {})
  vi.mocked(refresh.schedulePRWatchRead).mockImplementation((job, candidate, dueAt) => {
    schedulePRWatchEntry(queue, job, candidate, dueAt, false)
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
  const outcome: PRRefreshOutcome = {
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

const repository = { host: 'github.example.test', owner: 'example', repo: 'orca' }

function seedReplacementAction(db: SyncDatabase): void {
  db.prepare(`INSERT INTO pr_pending_actions (chat_id, anchor_item_id, anchor_revision,
    evidence_json, finished_at, resolve_deadline_at, verify_deadline_at, next_attempt_at, attempts)
    VALUES (?, ?, 1, ?, ?, ?, ?, ?, 0)`).run(
    'new-owner',
    'create',
    JSON.stringify([
      {
        kind: 'opened',
        target: {
          forgeHost: repository.host,
          owner: repository.owner,
          repo: repository.repo,
          number: 12
        }
      }
    ]),
    postTime + 1,
    postTime + 60_000,
    postTime + 60_000,
    postTime
  )
}

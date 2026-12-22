import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { parsePullRequestBotPost } from '../../../shared/native-chat/transcript/notices/native-chat-pull-request-bot-post'
import { runJournalTransaction } from '../../native-chat/agent-session-journal/database/journal-database'
import SyncDatabase from '../../sqlite/sync-database'
import { observePRReviewPosts, readPRReviewObservations } from './pr-review-observations'
import { applyPRWatchStorage, readPRWatchStorage } from './pr-watch-storage'
import { ensurePRWatchTables, insertPRChatAction } from './pr-watch-tables'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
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

it('only opens a bot notice URL for the PR identified by the saved journal item', () => {
  const itemId = agentJournalItemKey({
    provider: 'orca',
    clientMessageId: 'pr-review:github.com/example/orca#12:comment-id'
  })
  const text =
    'New comment by review-bot[bot] on orca#12.\nhttps://github.com/example/orca/pull/12#issuecomment-123'
  expect(parsePullRequestBotPost(text, itemId)).toEqual({
    kind: 'comment',
    author: 'review-bot[bot]',
    pr: 'orca#12',
    href: 'https://github.com/example/orca/pull/12#issuecomment-123'
  })
  expect(parsePullRequestBotPost(text.replace('github.com/', 'example.com/'), itemId)).toBeNull()
  expect(parsePullRequestBotPost(text.replace('/pull/12', '/pull/13'), itemId)).toBeNull()
})

it('distinguishes a failed final scan from a successful empty scan', async () => {
  const response = JSON.stringify({
    data: {
      repository: {
        pullRequest: { comments: page([]), reviews: page([]), reviewThreads: page([]) }
      }
    }
  })
  vi.mocked(ghExecFileAsync)
    .mockRejectedValueOnce(new Error('GitHub read timed out'))
    .mockResolvedValueOnce({ stdout: response, stderr: '' })
  const watch = {
    candidate: {
      cacheKey: 'pr-watch::checkout::12',
      repoId: 'example',
      repoKind: 'git' as const,
      repoPath: process.cwd(),
      branch: 'test',
      linkedPRNumber: 12,
      connectionId: null
    }
  }
  const unexpectedDatabaseCall = async () => {
    throw new Error('This scan should not modify the outbox')
  }
  const deps = {
    database: {
      readOnly: false,
      isClosed: false,
      read: unexpectedDatabaseCall,
      write: unexpectedDatabaseCall
    },
    logger: { warn: () => {} }
  }
  const prKey = 'github.example.test/example/orca#12'
  expect(await observePRReviewPosts(prKey, watch, true, postTime, deps, () => true)).toBeNull()
  expect(
    await observePRReviewPosts(prKey, watch, true, postTime + 120_000, deps, () => true)
  ).toEqual([])
})

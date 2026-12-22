import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runJournalTransaction } from '../../native-chat/agent-session-journal/database/journal-database'
import SyncDatabase from '../../sqlite/sync-database'
import { readPRReviewObservations, type PRReviewObservation } from './pr-review-observations'
import { applyPRWatchStorage, readPRWatchStorage } from './pr-watch-storage'
import { ensurePRWatchTables, insertPRChatAction } from './pr-watch-tables'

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

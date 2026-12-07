import { afterEach, describe, expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import {
  botGroupCompletedReply,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupTurn
} from '../../shared/bots/bot-group'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { BotGroupStore } from './bot-group-store'

const databases: Database[] = []
afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close()
  }
})

function makeGroup(): BotGroup {
  return {
    id: 'group-1',
    name: 'Studio',
    hostId: 'local',
    revision: 1,
    folder: 'group-studio',
    folderWorkspaceId: 'home-1',
    createdAt: 1,
    members: [
      { botId: 'bot-a', sessionId: 'bot-group-member-a' },
      { botId: 'bot-b', sessionId: 'bot-group-member-b' }
    ],
    replyMode: { kind: 'all' }
  }
}

function makeTurn(
  botId: string,
  operationId: string,
  overrides: Partial<BotGroupTurn> = {}
): BotGroupTurn {
  return {
    operationId,
    botId,
    botName: botId === 'bot-a' ? 'Scout' : 'Forge',
    avatar: null,
    agent: 'claude',
    sessionId: `bot-group-member-${botId}`,
    ...overrides
  }
}

function makeFrozenItems(turnItemId: string, itemId: string, text: string, completedAt: number) {
  const items: AgentJournalRenderItem[] = [
    {
      itemId: turnItemId,
      revision: 1,
      sequence: 1,
      observedAt: completedAt,
      turnScope: { kind: 'turn', turnItemId },
      body: { kind: 'turn', turnId: `turn-${turnItemId}`, state: 'completed', completedAt }
    },
    {
      itemId,
      revision: 1,
      sequence: 2,
      observedAt: completedAt,
      turnScope: { kind: 'turn', turnItemId },
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text }]
      }
    }
  ]
  return items
}

describe('BotGroupStore replyPreviews listing', () => {
  it('keeps each bot’s newest main-timeline reply, ignores threads and NO_REPLY, and persists across reopen', () => {
    const db = new Database(':memory:')
    databases.push(db)
    const store = new BotGroupStore(db)
    const group = makeGroup()
    store.put(group)

    const frozen = makeFrozenItems('turn-frozen', 'item-frozen', 'Retired member answer.', 150)
    const completed = botGroupCompletedReply(frozen)
    expect(completed).toEqual({
      text: 'Retired member answer.',
      full: 'Retired member answer.',
      completedAt: 150,
      messageId: 'item-frozen'
    })

    const messages: Omit<BotGroupMessage, 'sequence'>[] = [
      {
        id: 'post-1',
        groupId: group.id,
        author: { kind: 'owner' },
        text: 'First question',
        createdAt: 10,
        turns: [
          makeTurn('bot-a', 'op-a1', {
            reply: 'Slower older post answer.',
            replyAt: 300,
            replyMessageId: 'item-a1'
          }),
          makeTurn('bot-b', 'op-b-frozen', { frozenItems: frozen })
        ]
      },
      {
        id: 'post-2',
        groupId: group.id,
        author: { kind: 'owner' },
        text: 'Second question',
        createdAt: 20,
        turns: [
          makeTurn('bot-a', 'op-a2', {
            reply: 'Faster newer post answer.',
            replyAt: 200,
            replyMessageId: 'item-a2'
          }),
          makeTurn('bot-b', 'op-b-quiet', {
            reply: 'NO_REPLY',
            replyAt: 500,
            replyMessageId: 'item-b-quiet'
          })
        ]
      },
      {
        id: 'thread-post',
        groupId: group.id,
        threadId: 'thread-1',
        author: { kind: 'owner' },
        text: 'Thread question',
        createdAt: 30,
        turns: [
          makeTurn('bot-a', 'op-thread', {
            reply: 'Thread reply should not surface.',
            replyAt: 999,
            replyMessageId: 'item-thread'
          })
        ]
      }
    ]
    for (const message of messages) {
      store.append(message)
    }

    // Default listing omits replyPreviews unless opted in.
    expect(store.listing()[0].replyPreviews).toBeUndefined()

    const expected = [
      {
        source: 'turn',
        botId: 'bot-a',
        messageId: 'post-1',
        sequence: 1,
        operationId: 'op-a1',
        replyMessageId: 'item-a1',
        text: 'Slower older post answer.',
        at: 300
      },
      {
        source: 'turn',
        botId: 'bot-b',
        messageId: 'post-1',
        sequence: 1,
        operationId: 'op-b-frozen',
        replyMessageId: 'item-frozen',
        text: 'Retired member answer.',
        at: 150
      }
    ]
    expect(store.listing(true)[0].replyPreviews).toEqual(expected)

    // Reopening the store on the same DB produces identical previews.
    const reopened = new BotGroupStore(db)
    expect(reopened.listing(true)[0].replyPreviews).toEqual(expected)

    // Updating a main-timeline message invalidates the cached previews, keeps emoji intact at the
    // 500-code-unit cap, and ranks a turn with both a native reply and a newer peer answer by the
    // later timestamp.
    const second = reopened.message('post-2')!
    const longWithEmoji = `${'a'.repeat(499)}🎉`
    reopened.update({
      ...second,
      turns: second.turns.map((turn) =>
        turn.operationId === 'op-a2'
          ? {
              ...turn,
              reply: longWithEmoji,
              replyAt: 250,
              answer: 'Peer update.',
              answerAt: 450,
              replyMessageId: 'item-a2-new'
            }
          : turn
      )
    })
    expect(
      reopened.listing(true)[0].replyPreviews?.find((preview) => preview.botId === 'bot-a')
    ).toEqual({
      source: 'turn',
      botId: 'bot-a',
      messageId: 'post-2',
      sequence: 2,
      operationId: 'op-a2',
      replyMessageId: 'item-a2-new',
      text: 'a'.repeat(499),
      at: 450
    })
  })
})

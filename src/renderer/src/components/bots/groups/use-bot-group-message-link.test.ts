import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import { createBotGroupJournalIndexer } from '#shared/bots/groups/bot-group-journal'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { findBotGroupMemberMessage } from './use-bot-group-message-link'

const MEMBER = 'bot-group-member-1'

function row(
  itemId: string,
  sequence: number,
  body: AgentJournalRenderItem['body']
): AgentJournalRenderItem {
  const turnScope = { kind: 'turn', turnItemId: 'turn-1' } as const
  return { itemId, sequence, revision: 1, observedAt: sequence, turnScope, body }
}
const asked = agentJournalSubmissionKey('op-1')
const text = (words: string) => [{ type: 'text' as const, text: words }]
const items = [
  row(asked, 1, { kind: 'message', role: 'user', blocks: text('Which date?') }),
  row('turn-1', 2, { kind: 'turn', turnId: '1', state: 'completed', userItemId: asked }),
  row('answer', 3, { kind: 'message', role: 'assistant', blocks: text('The 3rd.') })
]
const chat = (loaded: AgentJournalRenderItem[], hasOlder: boolean) =>
  new Map([
    [
      MEMBER,
      {
        groupTurnItems: createBotGroupJournalIndexer()({ items: loaded, submissions: [] }, [
          'op-1'
        ]),
        readCurrent: true,
        hasOlder
      }
    ]
  ])
const post: BotGroupMessage = {
  id: 'post-1',
  groupId: 'group',
  sequence: 1,
  createdAt: 1,
  text: 'Which date?',
  author: { kind: 'owner' },
  turns: [
    {
      botId: 'bot-1',
      botName: 'Bot',
      avatar: null,
      sessionId: MEMBER,
      agent: 'claude',
      operationId: 'op-1',
      reply: null
    }
  ]
}

it("finds a message of a member's own chat where its room shows it", () => {
  const room = { messages: [post], hasEarlier: false, isRead: true }
  const find = (itemId: string, chats = chat(items, false)) =>
    findBotGroupMemberMessage(room, chats, { sessionId: MEMBER, itemId })
  expect(find('answer')).toEqual({ rowId: 'answer' })
  expect(find(asked)).toEqual({ rowId: 'post-1' })
  expect(find('nowhere')).toBe('missing')
  // A real chat keeps the question outside its turn's rows.
  expect(find(asked, chat(items.slice(1), false))).toEqual({ rowId: 'post-1' })
  // Its turn's rows are older than what the member's chat has loaded so far.
  expect(find('answer', chat([], true))).toBe('wait')
  expect(find('answer', new Map())).toBe('wait')
})

it('reads the room back to its start before a message counts as missing', () => {
  const room = { messages: [], hasEarlier: true, isRead: true }
  const target = { sessionId: MEMBER, itemId: 'answer' }
  expect(findBotGroupMemberMessage(room, chat([], false), target)).toBe('load-earlier')
})

it('does not wait for the chat of a removed member, which its room no longer reads', () => {
  const find = (itemId: string, hasEarlier: boolean) =>
    findBotGroupMemberMessage({ messages: [post], hasEarlier, isRead: false }, new Map(), {
      sessionId: MEMBER,
      itemId
    })
  expect(find('answer', true)).toBe('load-earlier')
  expect(find('answer', false)).toBe('cannot-tell')
  expect(find(asked, false)).toEqual({ rowId: 'post-1' })
})

import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  BotMoveChatJournalSchema,
  botMoveChatJournal,
  botMoveChatJournalNote
} from './bot-move-chat-journal'

const root = '/profile/agent-session-attachments'
const upload = '0f8fad5b-d9cb-469f-a165-70867728950e'

function item(body: unknown, at: number): AgentJournalRenderItem {
  return {
    itemId: `i${at}`,
    revision: 1,
    sequence: at,
    observedAt: at,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    body: body as AgentJournalItemBody
  }
}

describe('a moved chat’s Orca-only entries', () => {
  it('keeps cards and who sent Orca’s messages, skips what the transcript holds, finds uploads', () => {
    const items = [
      item({ kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }, 1),
      item(
        {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: `see ${root}/${upload}/shot.png` }]
        },
        2
      ),
      item(
        {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'please review' }],
          from: { kind: 'agent', senders: [{ name: 'planner' }], orchestration: null }
        },
        3
      ),
      item(
        {
          kind: 'bot-item-note',
          noteId: 'n1',
          by: 'bot',
          entries: [
            {
              uid: 'u',
              number: 4,
              title: 'Ship it',
              status: 'done',
              event: 'status',
              from: 'open',
              to: 'done'
            }
          ]
        },
        4
      ),
      item({ kind: 'tool-added', botId: 'b', tool: { name: 'Sentry' }, addedAt: 5 }, 5),
      item({ kind: 'tool-call', name: 'Read', state: 'completed' }, 6)
    ]
    const journal = botMoveChatJournal(items, root)
    expect(journal).toEqual({
      entries: [
        { at: 3, text: 'Message from planner: please review' },
        { at: 4, text: 'Item #4 Ship it: open → done' },
        { at: 5, text: 'Tool added: Sentry' }
      ],
      uploads: [upload]
    })
    expect(BotMoveChatJournalSchema.parse(JSON.parse(JSON.stringify(journal)))).toEqual(journal)

    const note = botMoveChatJournalNote(journal, 'host-a', '/home/b/bot')!
    expect(note).toContain('Moved from host-a.')
    expect(note).toContain('1970-01-01 00:00: Tool added: Sentry')
    expect(note).toContain('/home/b/bot/moved-attachments/')
    expect(botMoveChatJournalNote({ entries: [], uploads: [] }, 'host-a', '/h')).toBeNull()
  })
})

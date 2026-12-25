import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../../bots/bot.test-fixture'
import type { BotActingTurn } from '../../../../../bots/access/bot-request-asker'
import { ownerChatCard } from './bot-request-owner-card'
import type { ActingSender, ReceivingBot } from './bot-recipient'

const { writeInChat } = vi.hoisted(() => ({ writeInChat: vi.fn() }))
vi.mock('../../../../../bots/bot-chat-status-line', () => ({ writeInChat }))

const PROJECT_CHAT = '3f1c2b9e-4d5a-4b6c-8e7f-0a1b2c3d4e5f'
const BOT_CHAT = '9a8b7c6d-5e4f-4a3b-9c2d-1e0f2a3b4c5d'
const TURN: BotActingTurn = {
  rootItemId: null,
  askers: [{ kind: 'owner' }],
  askedBy: [{ kind: 'owner' }],
  request: null,
  actingOnRequestId: null,
  requestIds: [],
  wokenAt: null
}
const target = makeTestBot({ id: 'bot-answers', name: 'Answers', chatSessionId: BOT_CHAT })
const receiving: ReceivingBot = { bot: target, via: 'alias', chat: null }
const question = { type: 'question', subject: 'Which branch ships?' }

function acting(overrides: Partial<ActingSender>): ActingSender {
  return { sessionId: PROJECT_CHAT, bot: null, turn: TURN, conversation: null, ...overrides }
}

function cardsWritten(
  sender: ActingSender,
  params: { type?: string; subject: string } = question,
  asked: { askedInConversation?: string } = {}
): unknown[] {
  ownerChatCard(sender, receiving, params, asked).write({ messageId: 'msg-1' })
  return writeInChat.mock.calls
}

describe('ownerChatCard', () => {
  beforeEach(() => writeInChat.mockReset())

  it('leaves the card in a project chat that asked a bot', () => {
    expect(cardsWritten(acting({}))).toEqual([
      [
        PROJECT_CHAT,
        expect.objectContaining({
          botRequest: {
            toBotId: 'bot-answers',
            toBotName: 'Answers',
            purpose: 'question',
            subject: 'Which branch ships?',
            messageId: 'msg-1'
          }
        }),
        'bot-request'
      ]
    ])
  })

  it("still leaves it in a bot's own chat", () => {
    const sender = makeTestBot({ id: 'bot-asks' })
    expect(cardsWritten(acting({ bot: sender }))).toHaveLength(1)
  })

  it('leaves none for workers, group rooms, connector turns, status mail or no session', () => {
    expect(cardsWritten(acting({ worker: 'dispatch-1' }))).toEqual([])
    expect(cardsWritten(acting({ sessionId: 'bot-group-member-1' }))).toEqual([])
    expect(cardsWritten(acting({}), question, { askedInConversation: PROJECT_CHAT })).toEqual([])
    expect(cardsWritten(acting({}), { type: 'status', subject: 'FYI' })).toEqual([])
    expect(cardsWritten(acting({ sessionId: null }))).toEqual([])
  })
})

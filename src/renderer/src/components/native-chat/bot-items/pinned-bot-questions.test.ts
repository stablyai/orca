import { describe, expect, it } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { pinnedBotQuestionItems } from './pinned-bot-questions'

const bot = { chatSessionId: 'chat-home' }
const NOW = 1_000

function asking(number: number, eventId: string, fields: Partial<BotItem> = {}): BotItem {
  return makeTestBotItem(number, {
    status: 'needs_you',
    question: {
      eventId,
      text: 'Ship?',
      decisions: [{ question: 'Ship?', replies: [] }]
    },
    ...fields
  })
}

const pinned = (sessionId: string, items: BotItem[]): number[] =>
  pinnedBotQuestionItems(bot, sessionId, items, NOW).map((item) => item.number)

describe('pinnedBotQuestionItems', () => {
  it('keeps the oldest ask first, by event number rather than list order or text order', () => {
    expect(pinned('chat-home', [asking(1, 'e100'), asking(2, 'e9')])).toEqual([2, 1])
  })

  it('leaves out items with no question waiting on the owner', () => {
    expect(
      pinned('chat-home', [
        asking(1, 'e1', { status: 'working' }),
        asking(2, 'e2', { question: null }),
        // Needs you in prose, with no question line to answer.
        asking(3, 'e3', { question: { eventId: 'e3', text: 'Have a look.' } }),
        asking(4, 'e4', { snoozedUntil: NOW + 1 }),
        asking(5, 'e5', { snoozedUntil: NOW - 1 })
      ])
    ).toEqual([5])
  })

  it('pins an item in its own chat, and in Home Chat once that chat is deleted', () => {
    const other = { id: 'chat-other', kind: 'chat' as const, title: 'Other' }
    const items = [asking(1, 'e1', { chat: other })]
    expect(pinned('chat-home', items)).toEqual([])
    expect(pinned('chat-other', items)).toEqual([1])
    const deleted = [asking(1, 'e1', { chat: { ...other, gone: true } })]
    expect(pinned('chat-home', deleted)).toEqual([1])
    expect(pinned('chat-other', deleted)).toEqual([])
  })
})

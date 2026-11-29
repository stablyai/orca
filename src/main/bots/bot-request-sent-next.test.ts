import { expect, it } from 'vitest'
import { botRequestSentNext, type BotRequestRecord } from './bot-request-view'
import {
  BOT_REQUEST_UNREAD_NOTE,
  botRequestPendingText,
  sentRequestAwaitsWord
} from './bot-request-pending-view'

// A sent request's receipt says it was delivered, not read; only questions and handoffs outside a
// room expect the word Orca sends when the chat can't start or doesn't take it.

const record = (overrides: Partial<BotRequestRecord>): BotRequestRecord => ({
  fromBotId: 'asker',
  fromBotName: 'Asker',
  toBotId: 'helper',
  toBotName: 'Helper',
  purpose: 'handoff',
  depth: 1,
  askers: [],
  request: null,
  conversation: null,
  ...overrides
})

it('a handoff or question receipt says delivered is not read, and no longer that the bot has it now', () => {
  for (const purpose of ['handoff', 'question'] as const) {
    const next = botRequestSentNext(record({ purpose }))
    expect(next).toContain(BOT_REQUEST_UNREAD_NOTE)
    expect(next).not.toContain('has it now')
  }
})

it('status and room receipts promise nothing more', () => {
  expect(botRequestSentNext(record({ purpose: 'status' }))).not.toContain(BOT_REQUEST_UNREAD_NOTE)
  const group: NonNullable<BotRequestRecord['group']> = {
    id: 'room',
    rootRequestId: 'msg_root',
    rootSequence: 1,
    sourceSessionId: 'source',
    targetSessionId: 'target'
  }
  for (const purpose of ['handoff', 'question'] as const) {
    expect(botRequestSentNext(record({ purpose, group }))).not.toContain(BOT_REQUEST_UNREAD_NOTE)
  }
})

it('only a question or handoff to another computer gets the note', () => {
  expect(['question', 'handoff', 'status'].map(sentRequestAwaitsWord)).toEqual([true, true, false])
})

it('the pending word names its request and never says it ended', () => {
  const words = [
    botRequestPendingText(
      record({}),
      { id: 'msg_1', subject: 'Fix it' },
      {
        kind: 'not-started',
        card: false,
        reason: 'Claude never finished starting'
      }
    ),
    botRequestPendingText(record({}), { id: 'msg_1', subject: 'Fix it' }, { kind: 'untaken' })
  ]
  for (const text of words) {
    expect(text).toContain('msg_1')
    expect(text).not.toContain('do it yourself')
    expect(text).not.toContain("couldn't take it")
  }
  expect(words[0]).toContain('Claude never finished starting')
})

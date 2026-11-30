import { expect, it } from 'vitest'
import { botRequestSentNext, type BotRequestRecord } from './bot-request-view'
import {
  BOT_REQUEST_UNREAD_NOTE,
  BOT_REQUEST_UNREAD_NOTE_PAIRED,
  botRequestNotStartedText,
  sentRequestAwaitsWord
} from './bot-request-pending-view'

// A sent request's receipt says it was delivered, not read; only questions and handoffs outside a
// room expect the notice Orca sends when the chat's agent never starts for it.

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

it('receipts promise only the not-started notice', () => {
  for (const note of [BOT_REQUEST_UNREAD_NOTE, BOT_REQUEST_UNREAD_NOTE_PAIRED]) {
    expect(note).toMatch(/^Delivered, not read yet: /)
    expect(note).toContain("agent doesn't start for it")
    expect(note).not.toContain("doesn't take it")
  }
})

it('the not-started notice names its request and never says it ended', () => {
  const request = { id: 'msg_1', subject: 'Fix it' }
  const words = [
    botRequestNotStartedText(record({}), request, {
      card: false,
      reason: 'Claude never finished starting'
    }),
    botRequestNotStartedText(record({}), request, { card: true })
  ]
  for (const text of words) {
    expect(text).toContain('msg_1')
    expect(text).not.toContain('do it yourself')
  }
  expect(words[0]).toContain('Claude never finished starting')
  expect(words[0]).toContain("next turn that starts, so don't send it again")
  expect(words[1]).toContain('waits as a Retry card in that chat')
})

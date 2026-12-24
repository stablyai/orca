import { expect, it } from 'vitest'
import {
  botRequestSentNext,
  botRequestUnansweredText,
  botRequestView,
  type BotRequestRecord
} from './bot-request-view'
import {
  BOT_REQUEST_UNREAD_NOTE,
  BOT_REQUEST_UNREAD_NOTE_PAIRED,
  botRequestNotStartedText,
  sentRequestAwaitsWord
} from './bot-request-pending-view'
import { AGENT_SESSION_FAILURE_COPY } from '../../../shared/agent-session/failures/agent-session-failure-copy'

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

it('has a cross-machine sender with no card pass on the answer and say the recipient has an ended handoff', () => {
  const sent = record({ fromPairedComputer: 'Laptop', cardless: true, askers: [{ kind: 'owner' }] })
  expect(botRequestView(sent, 'm1', 'Asker').answerAppears).toContain(
    'which passes it on to your owner'
  )
  expect(botRequestUnansweredText(sent, 'ended')).toBe(
    "Helper read your handoff and ended its turn without a reply; the job is still Helper's, so don't redo it or call it dropped. Tell your owner in one line that Helper has it."
  )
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

it('receipts promise only the start-failure notice, and a stopped or closed chat waits for its next turn', () => {
  for (const note of [BOT_REQUEST_UNREAD_NOTE, BOT_REQUEST_UNREAD_NOTE_PAIRED]) {
    expect(note).toMatch(/^Delivered, not read yet: /)
    expect(note).toContain('agent fails to start for it')
    expect(note).toContain(
      'if that chat is stopped or closed, the message arrives on its next turn'
    )
    expect(note).not.toContain("doesn't start for it")
    expect(note).not.toContain("doesn't take it")
  }
})

it.each([
  AGENT_SESSION_FAILURE_COPY.claudeAccountSetupFailed,
  AGENT_SESSION_FAILURE_COPY.conversationOpenElsewhere,
  AGENT_SESSION_FAILURE_COPY.antigravitySystemNotSignedIn,
  'The agent said: "Build failed."  Check @@42@@ at /opt/send/again. Send your message to try again.'
])('keeps the full reason and explains redelivery for each notice variant (%s)', (reason) => {
  const request = { id: 'msg_1', subject: 'Fix it' }
  const opening = `Helper's chat didn't hand your handoff msg_1 ("Fix it") to its agent (${reason}), so Helper hasn't read it yet.`
  expect(botRequestNotStartedText(record({}), request, { card: false, reason })).toBe(
    `${opening} If that reason tells you to send it or try again, don't: Orca hands it over on that chat's next turn that starts. To prompt one, reply to this message: the reply goes to that chat.`
  )
  expect(botRequestNotStartedText(record({}), request, { card: true, reason })).toBe(
    `${opening} If that reason tells you to send it or try again, don't: it waits as a Retry card in that chat, and a later turn won't send it on its own. Ask Helper's owner to press Retry there, or decide without it and tell Helper so it doesn't also do it.`
  )
})

it.each([undefined, ''])('explains redelivery when the reason is absent (%j)', (reason) => {
  const request = { id: 'msg_1', subject: 'Fix it' }
  const opening =
    "Helper's chat didn't hand your handoff msg_1 (\"Fix it\") to its agent, so Helper hasn't read it yet."
  expect(botRequestNotStartedText(record({}), request, { card: false, reason })).toBe(
    `${opening} Orca hands it over on that chat's next turn that starts. To prompt one, reply to this message: the reply goes to that chat.`
  )
  expect(botRequestNotStartedText(record({}), request, { card: true, reason })).toBe(
    `${opening} It waits as a Retry card in that chat, and a later turn won't send it on its own. Ask Helper's owner to press Retry there, or decide without it and tell Helper so it doesn't also do it.`
  )
})

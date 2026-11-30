import { expect, it } from 'vitest'
import { botRequestSentNext, type BotRequestRecord } from './bot-request-view'
import {
  BOT_REQUEST_UNREAD_NOTE,
  BOT_REQUEST_UNREAD_NOTE_PAIRED,
  botRequestNotStartedText,
  sentRequestAwaitsWord
} from './bot-request-pending-view'
import {
  AGENT_SESSION_FAILURE_KINDS,
  isSubmissionRejectionKind
} from '../../shared/agent-session/failures/agent-session-failure'
import {
  AGENT_SESSION_FAILURE_COPY,
  sayAgentSessionFailureEnglish,
  type AgentSessionFailureCopyId
} from '../../shared/agent-session/failures/agent-session-failure-copy'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import { classifyDispatchRejection } from '../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'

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

// The reason is the chat owner's failure words; quoted to a sender told not to send it again, it
// must not tell them to send or try again.
const RESEND_ADVICE = /\b(send|try|run)\b[^.]*\b(again|once more)\b|\bsend (your|it)\b/i

/** The reason a not-started notice quotes, or '' when it quotes none. */
function quotedReason(reason: string): string {
  const text = botRequestNotStartedText(
    record({}),
    { id: 'msg_1', subject: 'Fix it' },
    {
      card: false,
      reason
    }
  )
  const open = 'to its agent ('
  const at = text.indexOf(open)
  return at === -1 ? '' : text.slice(at + open.length, text.indexOf('), so Helper'))
}

it('quotes every start failure without its advice to send again, still saying what went wrong', () => {
  const kinds = AGENT_SESSION_FAILURE_KINDS.filter(isSubmissionRejectionKind).filter(
    (kind) =>
      kind === 'hostStopped' ||
      classifyDispatchRejection({ reason: null, rejection: { kind } }).category === 'startFailed'
  )
  expect(kinds).toEqual(expect.arrayContaining(['hostStopped', 'startFailed', 'notSignedIn']))
  for (const kind of kinds) {
    const { reason } = agentSessionFailureWords(
      { kind },
      { surface: 'rejection', agentName: 'Claude' }
    )
    const quoted = quotedReason(reason)
    expect(quoted, kind).not.toMatch(RESEND_ADVICE)
    expect(quoted.startsWith(reason.split(/(?<=[.!?])\s+/)[0] ?? reason), kind).toBe(true)
  }
})

it('quotes no failure sentence Orca writes with its advice to send or try again', () => {
  const isCopyId = (id: string): id is AgentSessionFailureCopyId => id in AGENT_SESSION_FAILURE_COPY
  for (const id of Object.keys(AGENT_SESSION_FAILURE_COPY).filter(isCopyId)) {
    const words = sayAgentSessionFailureEnglish(id, {
      agent: 'Claude',
      command: 'resume',
      detail: 'x'
    })
    expect(quotedReason(`Claude couldn't start. ${words}`), id).not.toMatch(RESEND_ADVICE)
  }
  expect(quotedReason('The agent is not signed in. Sign in, then send your message again.')).toBe(
    'The agent is not signed in.'
  )
  expect(quotedReason('Send your message to try again.')).toBe('')
})

it('keeps a failure whose command, path or output only mentions again', () => {
  const ran = "Claude couldn't start: '/opt/run-again/claude' exited with \"try again later\"."
  const path = "Claude's Command /Users/me/send/again/claude isn't a program Orca can find."
  for (const failure of [ran, path]) {
    expect(quotedReason(`${failure} Send your message to try again.`)).toBe(failure)
  }
})

it('keeps a quoted detail whole, even when it holds a sentence break', () => {
  const quoted = 'Codex couldn\'t start: "Build failed. Try again later".'
  expect(quotedReason(`${quoted} Send your message to try again.`)).toBe(quoted)
  const curly = "Codex couldn't start: \u201cBuild failed. Try again later\u201d."
  expect(quotedReason(`${curly} Send your message to try again.`)).toBe(curly)
  const path = "Claude's Command is /opt/again/claude."
  expect(quotedReason(`${path} Send your message to try again.`)).toBe(path)
})

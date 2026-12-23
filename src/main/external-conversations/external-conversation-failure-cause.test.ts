import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import failures from '../../../cloud/packages/connector-contract/src/test-fixtures/failure-causes.json'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { ConnectorFailure } from '../../shared/connectors/connector-failure-contract'
import { connectorReplyTurnOutcome } from '../../shared/agent-session/journal/journal-connector-reply-turn'
import claudeConnectionFailed from '../claude/__fixtures__/claude-api-error-connection-failed.json'
import claudeRateLimited from '../claude/__fixtures__/claude-api-error-429.json'
import { createClaudeJournalTranslator } from '../claude/structured/journal/claude-structured-journal-translation'
import { createCodexJournalTranslator } from '../codex/structured/journal/codex-structured-journal-translation'
import { replyEventsOf } from '../connector-cloud/connector-reply-outbox'
import { openStopJournal } from '../native-chat/agent-session-journal/journal-stop-writer.test-fixture'
import type { ConversationChat } from './external-conversation-chat'
import { endedTurn } from './external-conversation-ended-turn'
import { turnFailure, type ChatTurnEnd } from './external-conversation-turn-ends'
import { localReplyText } from './local-connector-replies'

// A failed turn, from the provider's real frames through the real translator and journal, to the
// reply event sent to the cloud (its contract's own fixture) and the line a chat app shows.
const NOW = 1_800_000_000_000
const THREAD = 'thread-1'
const TURN = 'turn-1'
const CONVERSATION = { source: 'slack', externalId: 'T00000000:C00000000:1700000000.000100' }
const SECRET = 'sk-ant-api03-AbCdEf0123456789AbCdEf0123456789'
const PRIVATE = `${SECRET} at gateway.corp.internal for riley@example.com`

let journal: ReturnType<typeof openStopJournal>
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  journal = openStopJournal()
})
afterEach(() => {
  journal.close()
  vi.useRealTimers()
})

function claudeEnds(...frames: Record<string, unknown>[]): AgentJournalRenderItem[] {
  const translator = createClaudeJournalTranslator({ sink: journal.sink })
  const send = (message: Record<string, unknown>, startsTurn?: true) =>
    translator.handle({
      type: 'message',
      sessionId: 'chat-1',
      observedAt: NOW,
      message: { session_id: 'claude-session-1', parent_tool_use_id: null, ...message },
      ...(startsTurn ? { startsTurn } : {})
    })
  send(
    {
      type: 'user',
      uuid: 'prompt-1',
      message: { role: 'user', content: [{ type: 'text', text: 'fix the build' }] }
    },
    true
  )
  for (const frame of frames) {
    send(frame)
  }
  return journal.items()
}

const claudeFails = (result: Record<string, unknown>) =>
  claudeEnds({ type: 'result', subtype: 'success', is_error: true, num_turns: 1, ...result })

function codexFails(error: Record<string, unknown>): AgentJournalRenderItem[] {
  const translator = createCodexJournalTranslator({
    sink: journal.sink,
    primaryThreadId: () => THREAD,
    sessionId: 'chat-1'
  })
  const send = (method: string, params: Record<string, unknown>) =>
    translator.handle({
      type: 'notification',
      sessionId: 'chat-1',
      threadId: THREAD,
      method,
      params: { threadId: THREAD, ...params }
    })
  send('turn/started', { turn: { id: TURN } })
  send('error', { turnId: TURN, willRetry: false, error })
  send('turn/completed', { turn: { id: TURN, status: 'failed', error } })
  return journal.items()
}

async function posted(items: AgentJournalRenderItem[], agent: 'claude' | 'codex') {
  const turnRow = items.find((item) => item.body.kind === 'turn')
  const turnId = turnRow?.body.kind === 'turn' ? turnRow.body.turnId : ''
  const cursor = { epoch: 'e', sequence: Number.MAX_SAFE_INTEGER }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader calls only these journal reads.
  const chat = {
    journalReads: async () => ({
      operationWindow: async () => ({ snapshot: { items, submissions: [], cursor } }),
      canonicalItemIds: async () => []
    })
  } as unknown as ConversationChat
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: turnFailure reads only the news and the agent.
  const end = { agent, news: { outcome: 'failure', sessionId: 'chat-1' } } as ChatTurnEnd
  const { failure } = turnFailure(end, await endedTurn(chat, 'chat-1', turnId, cursor))
  const fill = {
    ...connectorReplyTurnOutcome({ outcome: 'failure', prose: '', bot: true }),
    answerDeliveryId: 'd1',
    filledAt: NOW,
    ...(failure ? { failure } : {})
  }
  const [event] = replyEventsOf([
    {
      account: 'account-a',
      deliveryId: 'd1',
      conversation: CONVERSATION,
      sessionId: 'chat-1',
      epoch: 'e',
      messageId: 'm1',
      queued: false,
      fill
    }
  ])
  const { timeZone: _timeZone, ...wire } = event?.failure ?? {}
  return {
    wire,
    raw: JSON.stringify(event),
    line: localReplyText(fill, 'Scout')
  }
}

const again = 'so Scout stopped. Send again in a moment.'
const unknown = (agent: string) =>
  `${agent} ran into an error, so Scout stopped. Send again to retry. Details are in Scout’s chat in Orca.`

it.each([
  [
    { api_error_status: 503, result: 'API Error: 503 All accounts are temporarily unavailable.' },
    { cause: 'unavailable', httpStatus: 503 },
    `Claude is unavailable right now (error 503), ${again}`
  ],
  [
    { api_error_status: 529, result: 'API Error: 529 Overloaded' },
    { cause: 'overloaded', httpStatus: 529 },
    `Claude is busy right now (error 529), ${again}`
  ],
  [
    { api_error_status: 429, result: 'API Error: Request rejected (429) · slow down' },
    { cause: 'overloaded', httpStatus: 429 },
    `Claude is busy right now (error 429), ${again}`
  ],
  // The status is read from its field, never from the words.
  [
    { api_error_status: null, result: 'API Error: 503 Unable to connect' },
    { cause: 'other' },
    unknown('Claude')
  ],
  [
    { api_error_status: 200, result: 'API Error: Something else' },
    { cause: 'other' },
    unknown('Claude')
  ]
])('says why Claude’s turn failed: %j', async (result, expected, line) => {
  const { wire, line: shown } = await posted(claudeFails(result), 'claude')
  expect(wire).toEqual({ category: 'agent_error', agentName: 'Claude', ...expected })
  expect(failures.sent).toContainEqual(wire)
  expect(shown).toBe(line)
})

it.each([
  [
    { message: 'Selected model is at capacity.', codexErrorInfo: 'serverOverloaded' },
    { cause: 'overloaded' },
    `Codex is busy right now, ${again}`
  ],
  [
    {
      message: 'stream disconnected before completion',
      codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }
    },
    { cause: 'connection_lost' },
    'Codex lost its connection, so Scout stopped. Send again to retry.'
  ],
  [
    {
      message: 'unexpected status 502 Bad Gateway',
      codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: 502 } }
    },
    { cause: 'unavailable', httpStatus: 502 },
    `Codex is unavailable right now (error 502), ${again}`
  ],
  [
    { message: 'internal error', codexErrorInfo: 'internalServerError' },
    { cause: 'unavailable' },
    `Codex is unavailable right now, ${again}`
  ],
  [
    { message: 'no such model', codexErrorInfo: 'modelNotFound' },
    { cause: 'model_unavailable' },
    'Codex can’t use the model Scout is set to, so Scout stopped. Ask the bot’s owner to pick another in Orca.'
  ],
  [{ message: 'odd', codexErrorInfo: 'other' }, { cause: 'other' }, unknown('Codex')],
  [{ message: 'odd' }, { cause: 'other' }, unknown('Codex')]
])('says why Codex’s turn failed: %j', async (error, expected, line) => {
  const { wire, line: shown } = await posted(codexFails(error), 'codex')
  expect(wire).toEqual({ category: 'agent_error', agentName: 'Codex', ...expected })
  expect(failures.sent).toContainEqual(wire)
  expect(shown).toBe(line)
})

it('reads the number from the frames Claude Code itself prints for a 429', async () => {
  const { wire, line } = await posted(claudeEnds(...claudeRateLimited.frames), 'claude')
  expect(wire).toMatchObject({ category: 'agent_error', cause: 'overloaded', httpStatus: 429 })
  expect(line).toBe(`Claude is busy right now (error 429), ${again}`)
})

it('reads a lost connection from the frames Claude Code itself prints, by that code alone', async () => {
  const { frames } = claudeConnectionFailed
  const { wire, line } = await posted(claudeEnds(...frames), 'claude')
  expect(wire).toEqual({ category: 'agent_error', agentName: 'Claude', cause: 'connection_lost' })
  expect(line).toBe('Claude lost its connection, so Scout stopped. Send again to retry.')
  journal.close()
  journal = openStopJournal()
  const other = frames.map((frame) => ({ ...frame, api_error: 'connection_failed_other' }))
  expect((await posted(claudeEnds(...other), 'claude')).wire).toMatchObject({ cause: 'other' })
})

it('never sends the agent’s words: a key, a host and an email stay on the machine', async () => {
  const claude = await posted(
    claudeFails({ api_error_status: 503, result: `API Error: 503 ${PRIVATE}`, errors: [PRIVATE] }),
    'claude'
  )
  journal.close()
  journal = openStopJournal()
  const codex = await posted(
    codexFails({
      message: PRIVATE,
      additionalDetails: PRIVATE,
      codexErrorInfo: { [PRIVATE]: { httpStatusCode: 503 } }
    }),
    'codex'
  )
  for (const { raw, line, wire } of [claude, codex]) {
    expect(wire).toHaveProperty('httpStatus', 503)
    for (const part of [SECRET, 'gateway.corp.internal', 'riley@example.com']) {
      expect(`${raw} ${line}`).not.toContain(part)
    }
  }
})

it('reads the fixture the cloud’s contract reads, the same way', () => {
  for (const failure of failures.sent) {
    expect(ConnectorFailure.parse(failure)).toEqual(failure)
  }
  for (const failure of failures.unreadable) {
    expect(ConnectorFailure.parse(failure)).toEqual({
      category: 'agent_error',
      agentName: 'Claude'
    })
  }
})

import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isAgentSessionReplyBoundaryFrame } from '../../../../shared/agent-session/journal/agent-session-reply-boundary'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { CodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import { CODEX_JOURNAL_ADMITTED } from './codex-structured-journal-contracts'
import { createCodexJournalTranslator } from './codex-structured-journal-translation'

type SinkRow = { identity: string; body: AgentJournalItemBody }

function translatorWithRows() {
  const rows: SinkRow[] = []
  const echoedVia = new Map<string, 'steer'>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the translator calls only these three echo probes
  const echoes = {
    receipt: (_identity: unknown, _itemId: string, clientId: string | null) => clientId,
    echoedVia: (clientMessageId: string) => echoedVia.get(clientMessageId) ?? null,
    sentVia: (clientMessageId: string) => echoedVia.get(clientMessageId) ?? null
  } as unknown as CodexDispatchEchoes
  const translator = createCodexJournalTranslator({
    sessionId: 'session',
    primaryThreadId: () => 'thread',
    sink: {
      appendItem: (identity, body) => {
        rows.push({ identity: agentJournalItemKey(identity), body })
      },
      appendTombstone: () => {},
      publish: () => {}
    },
    dispatchEchoes: echoes
  })
  const send = (method: string, params: Record<string, unknown>): void => {
    expect(
      translator.handle({
        type: 'notification',
        sessionId: 's',
        threadId: 'thread',
        method,
        params
      })
    ).toEqual(CODEX_JOURNAL_ADMITTED)
  }
  const steerInto = (clientMessageId: string): void => {
    echoedVia.set(clientMessageId, 'steer')
  }
  return { rows, send, steerInto }
}

const userEcho = (id: string) => ({
  type: 'userMessage',
  id,
  clientId: id,
  content: []
})

const agentMessage = (id: string, text: string, phase?: string) => ({
  type: 'agentMessage',
  id,
  text,
  ...(phase === undefined ? {} : { phase })
})

const toolCall = (id: string) => ({
  type: 'commandExecution',
  id,
  command: 'ls',
  aggregatedOutput: '',
  exitCode: 0,
  status: 'completed'
})

const isBoundaryRow = (row: SinkRow): boolean =>
  row.body.kind === 'status' && isAgentSessionReplyBoundaryFrame(row.body.providerFrame)

it('writes a reply boundary before steered mail after a completed answer', () => {
  const { rows, send, steerInto } = translatorWithRows()
  steerInto('mail-1')
  steerInto('mail-2')
  send('turn/started', { threadId: 'thread', turn: { id: 'turn-1' } })
  send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: userEcho('mail-1') })
  // A completed answer: prose, then its tool call, then the final message.
  send('item/started', {
    threadId: 'thread',
    turnId: 'turn-1',
    item: agentMessage('msg-1', '', 'commentary')
  })
  send('item/completed', {
    threadId: 'thread',
    turnId: 'turn-1',
    item: agentMessage('msg-1', 'Running the checks.', 'commentary')
  })
  send('item/started', { threadId: 'thread', turnId: 'turn-1', item: toolCall('call-1') })
  send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: toolCall('call-1') })
  send('item/completed', {
    threadId: 'thread',
    turnId: 'turn-1',
    item: agentMessage('msg-2', 'Worker finished. All checks pass.', 'final_answer')
  })
  // Steered mail: Codex echoes the userMessage item after the completed answer. The mail's own
  // bubble belongs to the submission path; the boundary lands here at the echo, after the answer.
  send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: userEcho('mail-2') })

  const boundaryIndex = rows.findIndex(isBoundaryRow)
  const answerIndex = rows.findIndex((row) => {
    if (row.body.kind !== 'message') {
      return false
    }
    const block = row.body.blocks[0]
    return block?.type === 'text' && block.text === 'Worker finished. All checks pass.'
  })
  expect(answerIndex).toBeGreaterThanOrEqual(0)
  expect(boundaryIndex).toBeGreaterThan(answerIndex)
  expect(boundaryIndex).toBe(rows.length - 1)
})

it('writes no reply boundary when steered mail interrupts narration', () => {
  const { rows, send, steerInto } = translatorWithRows()
  steerInto('mail-1')
  steerInto('mail-2')
  send('turn/started', { threadId: 'thread', turn: { id: 'turn-1' } })
  send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: userEcho('mail-1') })
  // Narration ends on words, but its tool call has not landed when the mail arrives.
  send('item/completed', {
    threadId: 'thread',
    turnId: 'turn-1',
    item: agentMessage('msg-1', 'Let me check the tests.', 'commentary')
  })
  send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: userEcho('mail-2') })
  // The narration's tool call only lands after the mail: commentary never arms a boundary,
  // so the fold still folds the narration the way main does.
  send('item/started', { threadId: 'thread', turnId: 'turn-1', item: toolCall('call-1') })
  send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: toolCall('call-1') })

  expect(rows.some(isBoundaryRow)).toBe(false)
})

it('rewrites the boundary once per steered echo, replay-safe by key', () => {
  const { rows, send, steerInto } = translatorWithRows()
  steerInto('mail-1')
  steerInto('mail-2')
  send('turn/started', { threadId: 'thread', turn: { id: 'turn-1' } })
  send('item/completed', {
    threadId: 'thread',
    turnId: 'turn-1',
    item: agentMessage('msg-1', 'All done.', 'final_answer')
  })
  send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: userEcho('mail-2') })
  const first = rows.filter(isBoundaryRow)
  expect(first).toHaveLength(1)
  // Codex re-echoes the item (start then completion); the stored key must not change.
  send('item/started', { threadId: 'thread', turnId: 'turn-1', item: userEcho('mail-2') })
  const again = rows.filter(isBoundaryRow)
  expect(again).toHaveLength(1)
  expect(again[0]?.identity).toBe(first[0]?.identity)
  // The early return above only proves dedupe: a second translator run must
  // derive the same boundary identity on its own.
  const replay = translatorWithRows()
  replay.steerInto('mail-1')
  replay.steerInto('mail-2')
  replay.send('turn/started', { threadId: 'thread', turn: { id: 'turn-1' } })
  replay.send('item/completed', {
    threadId: 'thread',
    turnId: 'turn-1',
    item: agentMessage('msg-1', 'All done.', 'final_answer')
  })
  replay.send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: userEcho('mail-2') })
  const rederived = replay.rows.filter(isBoundaryRow)
  expect(rederived).toHaveLength(1)
  expect(rederived[0]?.identity).toBe(first[0]?.identity)
})

it('keeps the boundary outside the provider message ordinal sequence', () => {
  const { rows, send, steerInto } = translatorWithRows()
  steerInto('mail-1')
  steerInto('mail-2')
  send('turn/started', { threadId: 'thread', turn: { id: 'turn-1' } })
  send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: userEcho('mail-1') })
  send('item/completed', {
    threadId: 'thread',
    turnId: 'turn-1',
    item: agentMessage('msg-1', 'All done.', 'final_answer')
  })
  send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: userEcho('mail-2') })
  const boundary = rows.filter(isBoundaryRow)
  expect(boundary).toHaveLength(1)
  // Resume restores provider messages by ordinal; a synthetic row must not occupy one.
  expect(boundary[0]?.identity.startsWith('codex:')).toBe(false)
  expect(boundary[0]?.identity.startsWith('orca:codex-reply-boundary%3A')).toBe(true)
})

it('spends the completed-answer arm on the accepted boundary', () => {
  const { rows, send, steerInto } = translatorWithRows()
  steerInto('mail-1')
  steerInto('mail-2')
  send('turn/started', { threadId: 'thread', turn: { id: 'turn-1' } })
  send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: userEcho('mail-1') })
  send('item/completed', {
    threadId: 'thread',
    turnId: 'turn-1',
    item: agentMessage('msg-1', 'All done.', 'final_answer')
  })
  send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: userEcho('mail-2') })
  expect(rows.filter(isBoundaryRow)).toHaveLength(1)
  // Commentary between the two steered echoes is not a completed answer: the spent arm
  // means the second echo writes no second boundary.
  send('item/completed', {
    threadId: 'thread',
    turnId: 'turn-1',
    item: agentMessage('msg-2', 'Still working.', 'commentary')
  })
  steerInto('mail-3')
  send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: userEcho('mail-3') })
  expect(rows.filter(isBoundaryRow)).toHaveLength(1)
})

it('writes no reply boundary without a steered send', () => {
  const { rows, send } = translatorWithRows()
  send('turn/started', { threadId: 'thread', turn: { id: 'turn-1' } })
  send('item/completed', {
    threadId: 'thread',
    turnId: 'turn-1',
    item: agentMessage('msg-1', 'All done.', 'final_answer')
  })
  // A person's own follow-up message echoes too, but no armed steer sent it.
  send('item/completed', { threadId: 'thread', turnId: 'turn-1', item: userEcho('typed-1') })
  expect(rows.some(isBoundaryRow)).toBe(false)
})

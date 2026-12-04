import { expect, it, vi } from 'vitest'
import { resolveClaudeReplayTurn } from './claude-replay-turn-resolution'
import { waitForReplay } from '../dispatch/claude-structured-dispatch-waiters'
import { claudeHeldSends } from './claude-command-lifecycle'
import { claudePromptUuidForSubmission } from '../lifecycle/claude-structured-session-id'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  awaitKeptClaudeReplaySettled,
  rearmKeptClaudeSubmission,
  rearmKeptClaudeSubmissions
} from '../../relay/claude-kept-submissions'
import type { ClaudeLateDispatchOutcome } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'

const SESSION = '00000000-0000-4000-8000-00000000c1a0'
const SENT = 'ec94ea32-e87c-4cef-9ff1-be319d2e77a5'
const RESULT = '5bfd911d-c26b-4598-bc75-959a8a2fd86d'

const lifecycle = (state: string): Record<string, unknown> => ({
  type: 'command_lifecycle',
  command_uuid: SENT,
  state,
  session_id: SESSION
})

// Frames Claude Code 2.1.330 sent for a prompt stopped while its UserPromptSubmit hook ran, trimmed to what is read.
// The result precedes lifecycle `cancelled`; the reverse order would release the send in doubt instead.
const stopFrames: Record<string, unknown>[] = [
  lifecycle('queued'),
  lifecycle('started'),
  {
    type: 'user',
    message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] },
    parent_tool_use_id: null,
    session_id: SESSION,
    uuid: '86166d82-2504-4a44-8f86-c94a7c967db4'
  },
  {
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    session_id: SESSION,
    uuid: RESULT,
    terminal_reason: 'aborted_streaming',
    user_message_uuid: SENT,
    user_message_uuids: [SENT]
  },
  lifecycle('cancelled')
]

function stop() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the uuid-correlated path reads only these fields; translator is optional.
  const session = {
    providerSessionId: SESSION,
    dispatchSequence: 0,
    dispatchWaiters: [],
    retiredDispatchWaiters: []
  } as unknown as ClaudeSession
  const { promise } = waitForReplay(session, false, SENT, 'key', 'client-1', null)
  const settled: ClaudeLateDispatchOutcome[] = []
  for (const frame of stopFrames) {
    resolveClaudeReplayTurn(session, frame, (outcome) => settled.push(outcome))
  }
  return { settled, promise, session }
}

it('settles a prompt Claude dropped on Stop as unrun, never under the result frame uuid', async () => {
  const { settled, promise, session } = stop()
  expect(settled).toHaveLength(1)
  expect(settled[0]).toMatchObject({ clientMessageId: 'client-1', state: 'rejected', unrun: true })
  expect(JSON.stringify(settled)).not.toContain(RESULT)
  expect(await promise).toBeNull()
  expect(session.dispatchWaiters).toHaveLength(0)
})

function freshClaudeSession(): ClaudeSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replay resolution reads only these session fields.
  return {
    providerSessionId: SESSION,
    dispatchSequence: 0,
    dispatchWaiters: [],
    retiredDispatchWaiters: []
  } as unknown as ClaudeSession
}

it('settles a re-armed pre-open submission on replayed user echo without polluting heldSends', () => {
  const session = freshClaudeSession()
  const chatId = 'chat-reattach'
  const clientMessageId = 'pre-open-msg'
  const expectedUuid = claudePromptUuidForSubmission(
    chatId,
    agentJournalSubmissionKey(clientMessageId)
  )
  rearmKeptClaudeSubmission(chatId, session, { clientMessageId, submittedAt: 1_000 }, [
    { type: 'text', text: 'hello after sigkill' }
  ])
  expect(claudeHeldSends(session).size).toBe(0)
  const settled: ClaudeLateDispatchOutcome[] = []
  resolveClaudeReplayTurn(
    session,
    {
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'hello after sigkill' }] },
      parent_tool_use_id: null,
      session_id: SESSION,
      uuid: expectedUuid
    },
    (outcome) => settled.push(outcome)
  )
  expect(settled).toEqual([
    {
      clientMessageId,
      providerIdentity: { provider: 'claude', sessionId: SESSION, uuid: expectedUuid }
    }
  ])
  expect(session.retiredDispatchWaiters).toHaveLength(0)
})

it('settles a re-armed pre-open submission on replayed result.user_message_uuids in a fresh session', () => {
  const session = freshClaudeSession()
  const chatId = 'chat-reattach'
  const clientMessageId = 'pre-open-result-msg'
  const expectedUuid = claudePromptUuidForSubmission(
    chatId,
    agentJournalSubmissionKey(clientMessageId)
  )
  rearmKeptClaudeSubmission(chatId, session, { clientMessageId, submittedAt: 1_000 }, [
    { type: 'text', text: 'answered via result frame' }
  ])
  const settled: ClaudeLateDispatchOutcome[] = []
  resolveClaudeReplayTurn(
    session,
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      terminal_reason: 'completed',
      session_id: SESSION,
      uuid: RESULT,
      user_message_uuid: expectedUuid,
      user_message_uuids: [expectedUuid]
    },
    (outcome) => settled.push(outcome)
  )
  expect(settled).toEqual([
    {
      clientMessageId,
      providerIdentity: { provider: 'claude', sessionId: SESSION, uuid: expectedUuid }
    }
  ])
  expect(session.retiredDispatchWaiters).toHaveLength(0)
})

it('re-arms unrecovered unknown handed-over submissions and skips closed connections on replay settle', async () => {
  const session = freshClaudeSession()
  const chatId = 'chat-reattach-unknown'
  const unrecoveredId = 'pre-open-unknown'
  const expectedUuid = claudePromptUuidForSubmission(
    chatId,
    agentJournalSubmissionKey(unrecoveredId)
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rearmKeptClaudeSubmissions calls only reads.input({ kind: 'recoverable-submissions' }) and reads.submissionBody().
  const reads = {
    input: async () => ({
      submissions: [
        {
          clientMessageId: unrecoveredId,
          dispatchState: 'unknown',
          handoverRecorded: true,
          handedOverAt: 1_000,
          submittedAt: 1_000
        },
        {
          clientMessageId: 'already-recovered',
          dispatchState: 'unknown',
          recovered: true,
          handoverRecorded: true,
          handedOverAt: 1_000,
          submittedAt: 1_000
        },
        {
          clientMessageId: 'queued-unhanded',
          dispatchState: 'pending',
          handoverRecorded: true,
          submittedAt: 1_000
        }
      ]
    }),
    submissionBody: async () => ({
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'ambiguous stdin write' }]
    })
  } as unknown as Parameters<typeof rearmKeptClaudeSubmissions>[2]
  await rearmKeptClaudeSubmissions(chatId, session, reads)
  expect(session.retiredDispatchWaiters.map((w) => w.clientMessageId)).toEqual([unrecoveredId])
  const settled: ClaudeLateDispatchOutcome[] = []
  resolveClaudeReplayTurn(
    session,
    {
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'ambiguous stdin write' }] },
      parent_tool_use_id: null,
      session_id: SESSION,
      uuid: expectedUuid
    },
    (outcome) => settled.push(outcome)
  )
  expect(settled).toEqual([
    {
      clientMessageId: unrecoveredId,
      providerIdentity: { provider: 'claude', sessionId: SESSION, uuid: expectedUuid }
    }
  ])

  const replaySettled = vi.fn(async () => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: awaitKeptClaudeReplaySettled reads only connection.closed and connection.kept.replaySettled.
  const closedSession = {
    connection: { closed: true, kept: { replaySettled } }
  } as unknown as ClaudeSession
  await awaitKeptClaudeReplaySettled(new Map([[chatId, closedSession]]))(chatId)
  expect(replaySettled).not.toHaveBeenCalled()
})

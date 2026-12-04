import { expect, it, vi } from 'vitest'
import { resolveClaudeReplayTurn } from './claude-replay-turn-resolution'
import { waitForReplay } from '../dispatch/claude-structured-dispatch-waiters'
import { claudeHeldSends, claudeHoldsDispatch } from './claude-command-lifecycle'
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rearmKeptClaudeSubmissions calls only reads.input({ kind: 'entered-submissions' }) and reads.submissionBody().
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
    submissionBody: async (id: string) => ({
      kind: 'message',
      role: 'user',
      blocks:
        id === unrecoveredId
          ? [
              {
                type: 'image-ref',
                path: '/nonexistent/must-not-open-on-startup.png',
                mimeType: 'image/png'
              },
              { type: 'text', text: '/review ambiguous stdin write' }
            ]
          : [{ type: 'text', text: 'already recovered message' }]
    })
  } as unknown as Parameters<typeof rearmKeptClaudeSubmissions>[2]
  await rearmKeptClaudeSubmissions(chatId, session, reads)
  // Both unrecovered and already-recovered handed-over unknowns re-arm (survives a second restart);
  // queued unhanded sends stay excluded. Slash command with image-ref preserves acceptsResult without reading disk.
  expect(session.retiredDispatchWaiters.map((w) => w.clientMessageId)).toEqual([
    unrecoveredId,
    'already-recovered'
  ])
  expect(session.retiredDispatchWaiters[0]?.acceptsResult).toBe(true)
  expect(session.retiredDispatchWaiters[0]?.replayContentKey).toBe('')
  const recoveredUuid = claudePromptUuidForSubmission(
    chatId,
    agentJournalSubmissionKey('already-recovered')
  )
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
  resolveClaudeReplayTurn(
    session,
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      terminal_reason: 'completed',
      session_id: SESSION,
      uuid: RESULT,
      user_message_uuid: recoveredUuid,
      user_message_uuids: [recoveredUuid]
    },
    (outcome) => settled.push(outcome)
  )
  expect(settled).toEqual([
    {
      clientMessageId: unrecoveredId,
      providerIdentity: { provider: 'claude', sessionId: SESSION, uuid: expectedUuid }
    },
    {
      clientMessageId: 'already-recovered',
      providerIdentity: { provider: 'claude', sessionId: SESSION, uuid: recoveredUuid }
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

it('treats replay-confirmed queued lifecycle on a re-armed waiter as held until settled', () => {
  const session = freshClaudeSession()
  const chatId = 'chat-reattach-lifecycle'
  const clientMessageId = 'queued-behind-running'
  const expectedUuid = claudePromptUuidForSubmission(
    chatId,
    agentJournalSubmissionKey(clientMessageId)
  )
  rearmKeptClaudeSubmission(chatId, session, { clientMessageId, submittedAt: 1_000 }, [
    { type: 'text', text: 'queued follow-up' }
  ])
  expect(claudeHeldSends(session).has(clientMessageId)).toBe(false)
  resolveClaudeReplayTurn(session, {
    type: 'command_lifecycle',
    command_uuid: expectedUuid,
    state: 'queued',
    session_id: SESSION
  })
  expect(claudeHeldSends(session).has(clientMessageId)).toBe(true)
  expect(claudeHoldsDispatch(session)).toBe(true)
  resolveClaudeReplayTurn(session, {
    type: 'command_lifecycle',
    command_uuid: expectedUuid,
    state: 'completed',
    session_id: SESSION
  })
  expect(claudeHeldSends(session).has(clientMessageId)).toBe(false)
  expect(claudeHoldsDispatch(session)).toBe(false)

  // Active started waiter released at idle emits unknown exactly once and clears lifecycle hold.
  const activeSession = freshClaudeSession()
  waitForReplay(activeSession, false, SENT, 'key', 'active-started', null)
  resolveClaudeReplayTurn(activeSession, {
    type: 'command_lifecycle',
    command_uuid: SENT,
    state: 'started',
    session_id: SESSION
  })
  const idleSettled: ClaudeLateDispatchOutcome[] = []
  resolveClaudeReplayTurn(
    activeSession,
    { type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: SESSION },
    (outcome) => idleSettled.push(outcome)
  )
  expect(idleSettled).toHaveLength(1)
  expect(idleSettled[0]).toMatchObject({ clientMessageId: 'active-started', state: 'unknown' })
  expect(claudeHeldSends(activeSession).size).toBe(0)
  expect(claudeHoldsDispatch(activeSession)).toBe(false)

  // Active queued waiter retired on completed-without-started clears lifecycle hold.
  const queuedSession = freshClaudeSession()
  waitForReplay(queuedSession, false, SENT, 'key', 'active-queued', null)
  resolveClaudeReplayTurn(queuedSession, {
    type: 'command_lifecycle',
    command_uuid: SENT,
    state: 'queued',
    session_id: SESSION
  })
  resolveClaudeReplayTurn(queuedSession, {
    type: 'command_lifecycle',
    command_uuid: SENT,
    state: 'completed',
    session_id: SESSION
  })
  expect(claudeHeldSends(queuedSession).size).toBe(0)
  expect(claudeHoldsDispatch(queuedSession)).toBe(false)
})

it('bounds body reads to 64 newest waiters, settles overflow UUIDs, blocks legacy fallback, and stops on cancel/closed pool', async () => {
  const session = freshClaudeSession()
  const chatId = 'chat-reattach-overflow'
  const bodyReads = vi.fn(async () => ({
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'hello' }]
  }))
  const submissions = Array.from({ length: 70 }, (_, index) => ({
    clientMessageId: `msg-${index}`,
    dispatchState: 'pending' as const,
    handoverRecorded: true as const,
    handedOverAt: 1_000 + index,
    submittedAt: 1_000 + index
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rearmKeptClaudeSubmissions calls only reads.input and reads.submissionBody.
  const reads = {
    input: async () => ({ submissions }),
    submissionBody: bodyReads
  } as unknown as Parameters<typeof rearmKeptClaudeSubmissions>[2]
  await rearmKeptClaudeSubmissions(chatId, session, reads)
  expect(bodyReads).toHaveBeenCalledTimes(64)
  expect(session.retiredDispatchWaiters).toHaveLength(64)
  // Newest sends receive full waiter slots; overflow sets replayContentFallbackBlocked.
  expect(session.retiredDispatchWaiters[0]?.clientMessageId).toBe('msg-69')
  expect(session.replayContentFallbackBlocked).toBe(true)
  const oldestUuid = claudePromptUuidForSubmission(chatId, agentJournalSubmissionKey('msg-0'))
  const newestUuid = claudePromptUuidForSubmission(chatId, agentJournalSubmissionKey('msg-69'))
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
      user_message_uuid: oldestUuid,
      user_message_uuids: [oldestUuid, newestUuid]
    },
    (outcome) => settled.push(outcome)
  )
  expect(settled.map((entry) => entry.clientMessageId).sort()).toEqual(['msg-0', 'msg-69'])

  // Cancellation during the first body read admits zero further reads or waiters.
  const cancelledSession = freshClaudeSession()
  const abort = new AbortController()
  const cancelBodyReads = vi.fn(async () => {
    abort.abort()
    return {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'cancelled' }]
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rearmKeptClaudeSubmissions calls only reads.input and reads.submissionBody.
  const cancelReads = {
    input: async () => ({ submissions }),
    submissionBody: cancelBodyReads
  } as unknown as Parameters<typeof rearmKeptClaudeSubmissions>[2]
  await rearmKeptClaudeSubmissions(chatId, cancelledSession, cancelReads, { signal: abort.signal })
  expect(cancelBodyReads).toHaveBeenCalledTimes(1)
  expect(cancelledSession.retiredDispatchWaiters).toHaveLength(0)

  // Closed JournalSqlReaderPool error without .code halts immediately without visiting remaining rows.
  const closedPoolSession = freshClaudeSession()
  const closedPoolReads = vi.fn(async () => {
    throw new Error('journal SQL reader pool is closed')
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rearmKeptClaudeSubmissions calls only reads.input and reads.submissionBody.
  const poolReads = {
    input: async () => ({ submissions }),
    submissionBody: closedPoolReads
  } as unknown as Parameters<typeof rearmKeptClaudeSubmissions>[2]
  await rearmKeptClaudeSubmissions(chatId, closedPoolSession, poolReads)
  expect(closedPoolReads).toHaveBeenCalledTimes(1)
  expect(closedPoolSession.retiredDispatchWaiters).toHaveLength(0)
})

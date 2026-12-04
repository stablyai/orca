import { expect, it, vi } from 'vitest'
import { resolveClaudeReplayTurn } from './claude-replay-turn-resolution'
import { waitForReplay } from '../dispatch/claude-structured-dispatch-waiters'
import { retireClaudeDispatchWaiters } from '../dispatch/claude-structured-dispatch'
import {
  claudeHeldSends,
  claudeHoldsDispatch,
  observeClaudeCommandLifecycle,
  releaseClaudeDispatchesUnansweredAtIdle
} from './claude-command-lifecycle'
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
      blocks: [
        {
          type: 'image-ref',
          path: '/nonexistent/must-not-open-on-startup.png',
          mimeType: 'image/png'
        },
        { type: 'text', text: '/review ambiguous stdin write' }
      ]
    })
  } as unknown as Parameters<typeof rearmKeptClaudeSubmissions>[2]
  await rearmKeptClaudeSubmissions(chatId, session, reads)
  expect(session.retiredDispatchWaiters.map((w) => w.clientMessageId)).toEqual([unrecoveredId])
  expect(session.retiredDispatchWaiters[0]?.acceptsResult).toBe(true)
  expect(session.retiredDispatchWaiters[0]?.replayContentKey).toBe('')
  expect(session.replayContentFallbackBlocked).toBe(true)
  const settled: ClaudeLateDispatchOutcome[] = []
  // Replayed echo of another send with identical text must never match by content fallback.
  resolveClaudeReplayTurn(
    session,
    {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'text', text: '/review ambiguous stdin write' }]
      },
      parent_tool_use_id: null,
      session_id: SESSION,
      uuid: '00000000-0000-4000-8000-00000000dead'
    },
    (outcome) => settled.push(outcome)
  )
  expect(settled).toEqual([])
  resolveClaudeReplayTurn(
    session,
    {
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: '/review ambiguous stdin write' }] },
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

it('tracks retired lifecycle holds, bounds kept rearming to 64 body reads, and honors cancellation', async () => {
  const chatId = 'chat-reattach-lifecycle'
  const session = freshClaudeSession()
  const submissions = Array.from({ length: 70 }, (_, i) => ({
    clientMessageId: `msg-${i}`,
    dispatchState: 'pending' as const,
    handoverRecorded: true,
    handedOverAt: 1_000 + i,
    submittedAt: 1_000 + i
  }))
  const bodyReads = vi.fn(async (id: string) => ({
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: `body ${id}` }]
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rearmKeptClaudeSubmissions calls only reads.input and reads.submissionBody.
  const reads = {
    input: async () => ({ submissions }),
    submissionBody: bodyReads
  } as unknown as Parameters<typeof rearmKeptClaudeSubmissions>[2]
  await rearmKeptClaudeSubmissions(chatId, session, reads)
  expect(bodyReads).toHaveBeenCalledTimes(64)
  expect(session.retiredDispatchWaiters).toHaveLength(64)
  expect(session.retiredDispatchWaiters[0]?.clientMessageId).toBe('msg-6')
  expect(session.retiredDispatchWaiters.at(-1)?.clientMessageId).toBe('msg-69')

  const heldUuid = claudePromptUuidForSubmission(chatId, agentJournalSubmissionKey('msg-6'))
  observeClaudeCommandLifecycle(session, {
    type: 'command_lifecycle',
    command_uuid: heldUuid,
    state: 'queued',
    session_id: SESSION
  })
  expect(claudeHeldSends(session).has('msg-6')).toBe(true)
  expect(claudeHoldsDispatch(session)).toBe(true)

  // Retiring a new active waiter clears its lifecycle and evicts an unheld retired waiter instead of held msg-6.
  const { waiter: live } = waitForReplay(session, false, 'live-uuid', '', 'live-msg', 2_000)
  live.commandLifecycle = 'started'
  retireClaudeDispatchWaiters(session)
  expect(live.commandLifecycle).toBeUndefined()
  expect(session.retiredDispatchWaiters.some((w) => w.clientMessageId === 'msg-6')).toBe(true)
  expect(session.retiredDispatchWaiters.some((w) => w.clientMessageId === 'msg-7')).toBe(false)

  // Queued retired waiter receiving `completed` without echo releases as unknown and clears its hold.
  const completedOutcomes: ClaudeLateDispatchOutcome[] = []
  observeClaudeCommandLifecycle(
    session,
    { type: 'command_lifecycle', command_uuid: heldUuid, state: 'completed', session_id: SESSION },
    (outcome) => completedOutcomes.push(outcome)
  )
  expect(completedOutcomes).toEqual([
    expect.objectContaining({ clientMessageId: 'msg-6', state: 'unknown' })
  ])
  expect(claudeHeldSends(session).has('msg-6')).toBe(false)

  // Started retired waiter releases at idle without double-emitting on active waiters.
  const startedUuid = claudePromptUuidForSubmission(chatId, agentJournalSubmissionKey('msg-69'))
  observeClaudeCommandLifecycle(session, {
    type: 'command_lifecycle',
    command_uuid: startedUuid,
    state: 'started',
    session_id: SESSION
  })
  const idleOutcomes: ClaudeLateDispatchOutcome[] = []
  releaseClaudeDispatchesUnansweredAtIdle(session, (outcome) => idleOutcomes.push(outcome))
  expect(idleOutcomes).toEqual([
    expect.objectContaining({ clientMessageId: 'msg-69', state: 'unknown' })
  ])
  expect(claudeHoldsDispatch(session)).toBe(false)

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

  // Closed JournalSqlReaderPool halts immediately without visiting remaining rows.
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

it('settles a rearmed normal text waiter on scalar user_message_uuid result without user_message_uuids', () => {
  const session = freshClaudeSession()
  const chatId = 'chat-scalar-uuid'
  const clientMessageId = 'plain-text-send'
  const expectedUuid = claudePromptUuidForSubmission(
    chatId,
    agentJournalSubmissionKey(clientMessageId)
  )
  rearmKeptClaudeSubmission(chatId, session, { clientMessageId, submittedAt: 1_000 }, [
    { type: 'text', text: 'plain text prompt' }
  ])
  expect(session.retiredDispatchWaiters[0]?.acceptsResult).toBe(false)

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
      user_message_uuid: expectedUuid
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

  // Aborted streaming scalar result still rejects an unrun non-slash rearmed waiter.
  const abortedId = 'aborted-text-send'
  const abortedUuid = claudePromptUuidForSubmission(chatId, agentJournalSubmissionKey(abortedId))
  rearmKeptClaudeSubmission(chatId, session, { clientMessageId: abortedId, submittedAt: 2_000 }, [
    { type: 'text', text: 'aborted prompt' }
  ])
  const abortedSettled: ClaudeLateDispatchOutcome[] = []
  resolveClaudeReplayTurn(
    session,
    {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      terminal_reason: 'aborted_streaming',
      session_id: SESSION,
      uuid: RESULT,
      user_message_uuid: abortedUuid
    },
    (outcome) => abortedSettled.push(outcome)
  )
  expect(abortedSettled).toEqual([
    expect.objectContaining({ clientMessageId: abortedId, state: 'rejected', unrun: true })
  ])
})

it('retireWaiter keeps all 64 provider-held retired waiters intact when retiring an incoming unheld waiter', () => {
  const session = freshClaudeSession()
  const chatId = 'chat-64-held'
  for (let i = 0; i < 64; i++) {
    const id = `held-${i}`
    rearmKeptClaudeSubmission(chatId, session, { clientMessageId: id, submittedAt: 1_000 + i }, [
      { type: 'text', text: `held ${i}` }
    ])
    const uuid = claudePromptUuidForSubmission(chatId, agentJournalSubmissionKey(id))
    observeClaudeCommandLifecycle(session, {
      type: 'command_lifecycle',
      command_uuid: uuid,
      state: 'queued',
      session_id: SESSION
    })
  }
  expect(session.retiredDispatchWaiters).toHaveLength(64)
  expect(claudeHeldSends(session).size).toBe(64)

  waitForReplay(session, false, 'incoming-unheld-uuid', '', 'incoming-unheld', 5_000)
  retireClaudeDispatchWaiters(session)

  expect(session.retiredDispatchWaiters).toHaveLength(64)
  expect(claudeHeldSends(session).size).toBe(64)
  expect(session.retiredDispatchWaiters.some((w) => w.clientMessageId === 'held-0')).toBe(true)
  expect(session.retiredDispatchWaiters.some((w) => w.clientMessageId === 'incoming-unheld')).toBe(
    false
  )
})

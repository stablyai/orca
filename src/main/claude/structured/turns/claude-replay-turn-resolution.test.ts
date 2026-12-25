import { expect, it } from 'vitest'
import { reportClaudeHeldSends } from '../dispatch/claude-held-send-reports'
import { claudeHeldSends } from './claude-command-lifecycle'
import {
  resolveClaudeReplayTurn,
  withClaudeReplaySettlements
} from './claude-replay-turn-resolution'
import {
  seedRetiredClaudeDispatchWaiters,
  waitForReplay
} from '../dispatch/claude-structured-dispatch-waiters'
import { claudeDispatchContentKey } from '../dispatch/claude-structured-dispatch-content'
import { claudePromptUuidForSubmission } from '../lifecycle/claude-structured-session-id'
import type { ClaudeLateDispatchOutcome } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../../../native-chat/agent-session-journal/database/journal-domain-schema'
import { SEND_HANDED_OVER_SQL } from '../../../native-chat/agent-session-journal/database/journal-submission-window-indexes'
import { runJournalSqlCommand } from '../../../native-chat/agent-session-journal/writing/journal-sql-command-dispatch'
import { readJournalSqlPoint } from '../../../native-chat/agent-session-journal/journal-sql-point-read'
import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'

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

function replaySession(): ClaudeSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveClaudeReplayTurn reads only these fields.
  return {
    providerSessionId: SESSION,
    dispatchSequence: 0,
    latestReadDispatchSequence: 0,
    dispatchWaiters: [],
    retiredDispatchWaiters: [],
    replayContentFallbackBlocked: false
  } as unknown as ClaudeSession
}

function stop() {
  const session = replaySession()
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

const idle = {
  type: 'system',
  subtype: 'session_state_changed',
  state: 'idle',
  session_id: SESSION
}

/** A CLI that never sends `command_lifecycle`, e.g. 2.1.92. */
function legacyConversation() {
  const session = replaySession()
  const settled: ClaudeLateDispatchOutcome[] = []
  const content = (text: string) => [{ type: 'text', text }]
  const receive = (frame: Record<string, unknown>) =>
    resolveClaudeReplayTurn(session, frame, (outcome) => settled.push(outcome))
  return {
    session,
    settled,
    receive,
    send: (sentUuid: string, text: string, clientMessageId: string) => {
      ++session.dispatchSequence
      const key = claudeDispatchContentKey(content(text))
      return waitForReplay(session, false, sentUuid, key, clientMessageId, 100)
    },
    echo: (uuid: string, text: string) =>
      receive({
        type: 'user',
        message: { role: 'user', content: content(text) },
        parent_tool_use_id: null,
        session_id: SESSION,
        uuid
      })
  }
}

it('releases a legacy-CLI prompt a steer preempted once the session goes idle', async () => {
  const { session, settled, receive, send, echo } = legacyConversation()
  const steerUuid = '10000000-0000-4000-8000-000000000002'
  const prompt = send('10000000-0000-4000-8000-000000000001', 'prompt', 'client-prompt')
  const steer = send(steerUuid, 'steer', 'client-steer')
  steer.waiter.steers = true

  // The CLI aborts the preempted request with a result that names no user message.
  receive({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    session_id: SESSION,
    uuid: RESULT
  })
  expect(settled).toHaveLength(0)

  echo(steerUuid, 'steer')
  expect(settled).toEqual([expect.objectContaining({ clientMessageId: 'client-steer' })])
  expect(await steer.promise).toBe(steerUuid)

  receive(idle)
  expect(settled.slice(1)).toEqual([
    {
      clientMessageId: 'client-prompt',
      state: 'unknown',
      reason: 'provider_idle_before_acknowledgement'
    }
  ])
  expect(await prompt.promise).toBeNull()
  expect(session.dispatchWaiters).toHaveLength(0)
})

it('keeps a legacy-CLI send written after the last echoed one through idle, so its echo opens its turn', () => {
  const { settled, receive, send, echo } = legacyConversation()
  const first = '10000000-0000-4000-8000-000000000001'
  const followUp = '10000000-0000-4000-8000-000000000002'
  send(first, 'first', 'client-first')
  echo(first, 'first')
  send(followUp, 'follow up', 'client-follow-up')

  receive(idle)
  expect(settled).toHaveLength(1)
  expect(echo(followUp, 'follow up')).toEqual({
    requestedAt: 100,
    clientMessageId: 'client-follow-up'
  })
})

it('joins a re-identified echo to a later send unless a send left in doubt has the same content', () => {
  const { session, settled, receive, send, echo } = legacyConversation()
  const steerUuid = '10000000-0000-4000-8000-000000000002'
  send('10000000-0000-4000-8000-000000000001', 'continue', 'client-in-doubt')
  send(steerUuid, 'steer', 'client-steer')
  echo(steerUuid, 'steer')
  receive(idle)
  expect(session.retiredDispatchWaiters).toHaveLength(1)
  settled.length = 0

  send('10000000-0000-4000-8000-000000000003', 'run the tests', 'client-later')
  expect(echo('20000000-0000-4000-8000-000000000003', 'run the tests')).toEqual({
    requestedAt: 100,
    clientMessageId: 'client-later'
  })
  expect(settled).toEqual([
    {
      clientMessageId: 'client-later',
      providerIdentity: {
        provider: 'claude',
        sessionId: SESSION,
        uuid: '20000000-0000-4000-8000-000000000003'
      }
    }
  ])

  // Either send could own this echo, so neither is credited.
  send('10000000-0000-4000-8000-000000000004', 'continue', 'client-same-words')
  expect(echo('20000000-0000-4000-8000-000000000004', 'continue')).toBeNull()
  expect(settled).toHaveLength(1)
  expect(session.dispatchWaiters).toHaveLength(1)
  expect(session.retiredDispatchWaiters).toHaveLength(1)
})

it('rebuilds retired waiters from claudeSnapshot so post-restart echoes settle handed-over sends', async () => {
  const orcaSessionId = 'orca_session_id:00000000-0000-4000-8000-000000001387'
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    const epoch = 'epoch-1'
    const target = { sessionId: orcaSessionId, epoch, ownerToken: 'owner-1' }
    db.prepare(
      `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence) VALUES(?,?,?,0,1)`
    ).run('ws-1', orcaSessionId, epoch)
    const run = async (command: Parameters<typeof runJournalSqlCommand>[2]) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        await runJournalSqlCommand(db, '', command, command.savedAt ?? 0)
        db.exec('COMMIT')
      } catch (error) {
        if (db.isTransaction) {
          db.exec('ROLLBACK')
        }
        throw error
      }
    }
    const submit = async (
      clientMessageId: string,
      text: string,
      savedAt: number,
      handoverAt?: number
    ) => {
      const body = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text }]
      }
      await run({
        target,
        savedAt,
        facts: {
          identity: {
            sessionId: orcaSessionId,
            workspaceId: 'ws-1',
            hostId: 'local',
            agent: 'claude',
            providerHandle: null
          }
        },
        operation: {
          kind: 'submission',
          input: {
            clientMessageId,
            body,
            payloadFingerprint: agentSessionSendBodyFingerprint(orcaSessionId, body),
            fence: 1,
            handoverRecorded: true
          }
        }
      })
      if (handoverAt !== undefined) {
        await run({
          target,
          savedAt: handoverAt,
          operation: {
            kind: 'handover',
            input: {
              clientMessageId,
              body,
              fence: 1,
              turnScope: { kind: 'thread' }
            }
          }
        })
      }
    }
    await submit('mail-pending', 'pending mail', 1000, 1010)
    await submit('mail-unknown', 'unknown mail', 1020, 1030)
    await run({
      target,
      savedAt: 1040,
      operation: {
        kind: 'late-dispatch',
        input: { clientMessageId: 'mail-unknown', state: 'unknown', reason: 'restart', fence: 1 }
      }
    })
    await submit('mail-queued', 'queued before handover', 1050)

    const reads = journalSqlReads(
      { point: async (req) => readJournalSqlPoint(db, req) },
      orcaSessionId
    )
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT message_id, submitted_at FROM journal_submission_attempts
        WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state IN ('pending','unknown')
          AND ${SEND_HANDED_OVER_SQL} IS NOT NULL
        ORDER BY ordinal DESC, message_id DESC LIMIT 65`
      )
      .all(orcaSessionId, epoch)
      .map((row) => String(row.detail))
      .join(' ')
    expect(plan).toContain('journal_submission_unsettled_handed_over')

    const snapshot = await reads.claudeSnapshot()
    expect(snapshot.unansweredSends).toEqual([
      { clientMessageId: 'mail-pending', requestedAt: 1000 },
      { clientMessageId: 'mail-unknown', requestedAt: 1020 }
    ])

    const session = replaySession()
    seedRetiredClaudeDispatchWaiters(session, orcaSessionId, snapshot.unansweredSends)

    const settled: ClaudeLateDispatchOutcome[] = []
    const record = (outcome: ClaudeLateDispatchOutcome) => settled.push(outcome)

    // Unrelated UUID must never claim a seeded waiter via content fallback.
    resolveClaudeReplayTurn(
      session,
      {
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'pending mail' }] },
        parent_tool_use_id: null,
        session_id: SESSION,
        uuid: '11111111-1111-4111-8111-111111111111'
      },
      record
    )
    expect(settled).toHaveLength(0)

    // Seeded waiters must not block legacy content-fallback correlation for a fresh dispatch.
    const freshContent = [{ type: 'text', text: 'fresh prompt' }]
    waitForReplay(
      session,
      false,
      '22222222-2222-4222-8222-222222222222',
      claudeDispatchContentKey(freshContent),
      'fresh-1',
      1500
    )
    const freshSettled: ClaudeLateDispatchOutcome[] = []
    resolveClaudeReplayTurn(
      session,
      {
        type: 'user',
        message: { role: 'user', content: freshContent },
        parent_tool_use_id: null,
        session_id: SESSION,
        uuid: '33333333-3333-4333-8333-333333333333'
      },
      (outcome) => freshSettled.push(outcome)
    )
    expect(freshSettled).toHaveLength(1)
    expect(freshSettled[0]).toMatchObject({ clientMessageId: 'fresh-1' })
    expect(session.dispatchWaiters).toHaveLength(0)

    // A post-restart lifecycle cancellation must leave a seeded send in doubt, never reject it as unrun.
    const cancelSettled: ClaudeLateDispatchOutcome[] = []
    resolveClaudeReplayTurn(
      session,
      {
        type: 'command_lifecycle',
        command_uuid: claudePromptUuidForSubmission(
          orcaSessionId,
          agentJournalSubmissionKey('mail-pending')
        ),
        state: 'cancelled',
        session_id: SESSION
      },
      (outcome) => cancelSettled.push(outcome)
    )
    expect(cancelSettled).toEqual([
      {
        clientMessageId: 'mail-pending',
        state: 'unknown',
        reason: expect.any(String)
      }
    ])

    for (const [id, text] of [
      ['mail-pending', 'pending mail'],
      ['mail-unknown', 'unknown mail']
    ] as const) {
      const expectedUuid = claudePromptUuidForSubmission(
        orcaSessionId,
        agentJournalSubmissionKey(id)
      )
      resolveClaudeReplayTurn(
        session,
        {
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text }] },
          parent_tool_use_id: null,
          session_id: SESSION,
          uuid: expectedUuid
        },
        record
      )
    }

    expect(settled).toHaveLength(2)
    expect(session.retiredDispatchWaiters).toHaveLength(0)

    for (const outcome of settled) {
      expect('providerIdentity' in outcome).toBe(true)
      if ('providerIdentity' in outcome) {
        await run({
          target,
          savedAt: 2000,
          operation: {
            kind: 'late-dispatch',
            input: {
              clientMessageId: outcome.clientMessageId,
              state: 'accepted',
              providerIdentity: outcome.providerIdentity,
              fence: 2
            }
          }
        })
      }
    }

    expect((await reads.submission('mail-pending'))?.dispatchState).toBe('accepted')
    expect((await reads.submission('mail-unknown'))?.dispatchState).toBe('accepted')
    expect((await reads.submission('mail-queued'))?.dispatchState).toBe('pending')
  } finally {
    db.close()
  }
})

it('reports waiter changes made while publishing a frame without settlements', async () => {
  const session = replaySession()
  const changes: string[][] = []
  reportClaudeHeldSends(session, () => changes.push([...claudeHeldSends(session)]))
  const publish = (action: () => void) => withClaudeReplaySettlements(session, [], action, () => {})
  publish(() => {
    waitForReplay(session, false, SENT, 'key', 'client-1', null)
  })
  await Promise.resolve()
  publish(() => resolveClaudeReplayTurn(session, lifecycle('cancelled')))
  await Promise.resolve()
  expect(changes).toEqual([['client-1'], []])
})

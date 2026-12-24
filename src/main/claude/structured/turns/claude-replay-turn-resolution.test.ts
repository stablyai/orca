import { expect, it } from 'vitest'
import { resolveClaudeReplayTurn } from './claude-replay-turn-resolution'
import {
  holdKeptClaudeSends,
  seedRetiredClaudeDispatchWaiters,
  waitForReplay
} from '../dispatch/claude-structured-dispatch-waiters'
import { claudeDispatchContentKey } from '../dispatch/claude-structured-dispatch-content'
import { claudePromptUuidForSubmission } from '../lifecycle/claude-structured-session-id'
import type { ClaudeLateDispatchOutcome } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../../../native-chat/agent-session-journal/database/journal-domain-schema'
import { SEND_HANDED_OVER_SQL } from '../../../native-chat/agent-session-journal/database/journal-submission-window-indexes'
import { runJournalSqlCommand } from '../../../native-chat/agent-session-journal/writing/journal-sql-command-dispatch'
import { readJournalSqlPoint } from '../../../native-chat/agent-session-journal/journal-sql-point-read'
import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'

const SESSION = '00000000-0000-4000-8000-00000000c1a0'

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
        const { payload_json } = db
          .prepare('SELECT payload_json FROM journal_submission_attempts WHERE message_id=?')
          .get(clientMessageId)!
        await run({
          target,
          savedAt: handoverAt,
          operation: {
            kind: 'handover',
            input: {
              clientMessageId,
              fence: 1,
              turnScope: { kind: 'thread' },
              acceptedSequence: JSON.parse(String(payload_json)).acceptedSequence,
              carries: [],
              handedOverAt: handoverAt,
              renew: false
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

it('leaves a pre-reopen send in doubt instead of unrun on an aborted_streaming result', () => {
  const orcaSessionId = 'orca_session_id:00000000-0000-4000-8000-000000001388'
  const session = replaySession()
  seedRetiredClaudeDispatchWaiters(session, orcaSessionId, [
    { clientMessageId: 'slash-before-restart', requestedAt: 1000 }
  ])
  holdKeptClaudeSends(session, new Set(['slash-before-restart']))
  const sentUuid = claudePromptUuidForSubmission(
    orcaSessionId,
    agentJournalSubmissionKey('slash-before-restart')
  )
  const settled: ClaudeLateDispatchOutcome[] = []
  resolveClaudeReplayTurn(
    session,
    {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      terminal_reason: 'aborted_streaming',
      session_id: SESSION,
      uuid: 'res-abort',
      user_message_uuid: sentUuid
    },
    (outcome) => settled.push(outcome)
  )
  expect(settled).toEqual([
    {
      clientMessageId: 'slash-before-restart',
      state: 'unknown',
      reason: expect.any(String)
    }
  ])
  expect(session.dispatchWaiters).toHaveLength(0)
  expect(session.retiredDispatchWaiters).toHaveLength(1)
})

// The transcript saves a command's row under the sent uuid, so a rewind has to name that one.
it('records a command under its sent uuid, not the uuid of the result confirming it', () => {
  const session = replaySession()
  const sentUuid = '10000000-0000-4000-8000-000000000009'
  const key = claudeDispatchContentKey([{ type: 'text', text: '/compact' }])
  void waitForReplay(session, true, sentUuid, key, 'compact-1', 100)
  session.dispatchWaiters[0]!.command = true
  const settled: ClaudeLateDispatchOutcome[] = []
  resolveClaudeReplayTurn(
    session,
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      session_id: SESSION,
      uuid: '20000000-0000-4000-8000-000000000009',
      user_message_uuid: sentUuid
    },
    (outcome) => settled.push(outcome)
  )
  expect(settled).toEqual([
    {
      clientMessageId: 'compact-1',
      providerIdentity: { provider: 'claude', sessionId: SESSION, uuid: sentUuid }
    }
  ])
})

import { refusedBy } from './structured-agent-session-continuation-verdict'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { createStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import {
  continuationDeps,
  RESTART_CONTINUATION_UNANSWERED,
  startStructuredAgentSessionContinuation,
  type StructuredAgentSessionContinuationHost
} from './structured-agent-session-restart-continuation'

const BASE_TIME = 1_800_000_000_000
const WORKSPACE_ID = 'workspace-restart-deadline'

const roots: string[] = []
const openJournals: SqlAgentSessionJournal[] = []

afterEach(async () => {
  await Promise.allSettled(openJournals.splice(0).map((journal) => journal.close()))
  await closeTestAgentSessionRecordStores()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

it('moves durable dispatchState pending -> unknown only when handedOverAt is set, leaving host-held sends untouched', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-restart-held-'))
  roots.push(root)
  let clock = BASE_TIME
  const now = () => {
    clock += 10
    return clock
  }
  const journalDatabase = await openTestAgentSessionDatabase(root)
  const openChat = async (sessionId: string) => {
    const journal = await SqlAgentSessionJournal.open({
      database: journalDatabase,
      identity: {
        sessionId,
        workspaceId: WORKSPACE_ID,
        hostId: 'local',
        agent: 'claude',
        providerHandle: claudeProviderHandle(`prov-${sessionId}`, null)
      },
      now
    })
    openJournals.push(journal)
    return journal
  }

  const handedOverJournal = await openChat('chat-handed-over')
  const hostHeldVerdictJournal = await openChat('chat-host-held-verdict')
  const hostHeldDeadlineJournal = await openChat('chat-host-held-deadline')
  const sessions = new Map([
    ['chat-handed-over', { journal: handedOverJournal }],
    ['chat-host-held-verdict', { journal: hostHeldVerdictJournal }],
    ['chat-host-held-deadline', { journal: hostHeldDeadlineJournal }]
  ])

  const clientMessageIds = new Map<string, string>()
  const host: Omit<StructuredAgentSessionContinuationHost, 'stillResumable'> = {
    sessions,
    conversationFence: () => 1,
    send: async ({ envelope, body }) => {
      const journal = sessions.get(envelope.sessionId)!.journal
      clientMessageIds.set(envelope.sessionId, envelope.clientOperationId)
      await journal.appendSubmission({
        clientMessageId: envelope.clientOperationId,
        payloadFingerprint: envelope.payloadFingerprint,
        body,
        fence: 1,
        handoverRecorded: true,
        origin: 'host'
      })
      if (envelope.sessionId === 'chat-handed-over') {
        await journal.resolveDispatch({
          clientMessageId: envelope.clientOperationId,
          state: 'pending',
          turnScope: AGENT_JOURNAL_THREAD_SCOPE,
          fence: 1
        })
      }
      const submission = await journal.reads.submission(envelope.clientOperationId)
      return {
        ok: true,
        replayed: false,
        fence: 1,
        cursor: journal.cursor(),
        value: { clientMessageId: envelope.clientOperationId, submission: submission! }
      }
    },
    awaitSendHandedOver: async (sessionId, clientMessageId) => {
      const submission = await sessions.get(sessionId)!.journal.reads.submission(clientMessageId)
      return submission ? { value: { clientMessageId, submission } } : undefined
    },
    awaitSendSettlement: async () => undefined,
    awaitSendDispatched: async () => undefined,
    logger: createStructuredAgentSessionLogger(),
    now
  }

  const handedStarted = await startStructuredAgentSessionContinuation(
    continuationDeps(host, async () => true),
    'chat-handed-over',
    {},
    'cont-handed-over'
  )
  expect('verdict' in handedStarted).toBe(true)
  if ('verdict' in handedStarted) {
    await handedStarted.settleUnanswered()
  }

  const heldVerdictStarted = await startStructuredAgentSessionContinuation(
    continuationDeps(host, async () => true),
    'chat-host-held-verdict',
    {},
    'cont-host-held-verdict'
  )
  expect('verdict' in heldVerdictStarted).toBe(true)
  if ('verdict' in heldVerdictStarted) {
    await heldVerdictStarted.verdict()
  }

  const heldDeadlineStarted = await startStructuredAgentSessionContinuation(
    continuationDeps(host, async () => true),
    'chat-host-held-deadline',
    {},
    'cont-host-held-deadline'
  )
  expect('verdict' in heldDeadlineStarted).toBe(true)
  if ('verdict' in heldDeadlineStarted) {
    // Exercise deadline settleUnanswered() directly on an unclaimed host-held continuation.
    await heldDeadlineStarted.settleUnanswered()
  }

  const handedSubmission = await handedOverJournal.reads.submission(
    clientMessageIds.get('chat-handed-over')!
  )
  expect(handedSubmission?.handedOverAt).toBeTypeOf('number')
  expect(handedSubmission?.dispatchState).toBe('unknown')
  expect(handedSubmission?.reason).toBe(RESTART_CONTINUATION_UNANSWERED)

  for (const [sessionId, journal] of [
    ['chat-host-held-verdict', hostHeldVerdictJournal],
    ['chat-host-held-deadline', hostHeldDeadlineJournal]
  ] as const) {
    const heldSubmission = await journal.reads.submission(clientMessageIds.get(sessionId)!)
    expect(heldSubmission?.handedOverAt).toBeUndefined()
    expect(heldSubmission?.dispatchState).toBe('pending')
  }
})

it('leaves an outdated CLI for the person to update', () => {
  const rejection = agentSessionFailureFact('startFailed', {
    refusal: {
      code: 'agent_session_operation_invalid',
      details: {
        reason: 'attachFailed',
        agentInstallation: { agent: 'claude', installedVersion: '1.0.0', minimumVersion: '2.0.0' }
      }
    }
  })
  expect(
    refusedBy('chat', { dispatchState: 'rejected', handoverRecorded: true, rejection })
      .transientStart
  ).toBeUndefined()
})

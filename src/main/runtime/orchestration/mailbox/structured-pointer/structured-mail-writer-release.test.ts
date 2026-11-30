import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { codexProviderHandle } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  chat,
  fakeCodex,
  launch,
  startThread
} from '../../../../codex/app-server/shared-servers/codex-shared-server-pool-fixture'
import { openCodexThread } from '../../../../codex/structured/threads/codex-structured-thread-open'
import { ensureAgentSessionAttachmentClaimTables } from '../../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { AgentSessionAcquisitionRefusal } from '../../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { runJournalTransaction } from '../../../../native-chat/agent-session-journal/database/journal-database'
import { applyJournalDomainDispatch } from '../../../../native-chat/agent-session-journal/journal-domain-dispatch'
import { readJournalDomainMailObservation } from '../../../../native-chat/agent-session-journal/journal-domain-mail-observation'
import { migrateJournalDomainSchema } from '../../../../native-chat/agent-session-journal/journal-domain-schema'
import { applyJournalDomainSubmission } from '../../../../native-chat/agent-session-journal/journal-domain-submission-admission'
import { JournalSqlScope } from '../../../../native-chat/agent-session-journal/journal-sql-scope'
import type { ResolveDispatchInput } from '../../../../native-chat/agent-session-journal/journal-store-contracts'
import Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'

const sessionId = testOrcaSessionId('93b0f387-828e-43b5-b4a0-5c2238c30017')
const savedAt = 1_800_000_000_000

it('accepts a previously refused report once after the exact pooled writer lets go', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-mail-writer-release-'))
  const db = new OrchestrationDb(':memory:')
  const journal = new Database(':memory:')
  const { pool } = fakeCodex()
  const writer = await pool.open(launch(), chat().handlers, { sessionId: 'writer', skillRoots: [] })
  const recipient = await pool.open(launch(), chat().handlers, { sessionId, skillRoots: [] })
  try {
    const thread = await startThread(writer)
    const target = { sessionId, epoch: 'epoch' }
    migrateJournalDomainSchema(journal)
    ensureAgentSessionAttachmentClaimTables(journal)
    journal
      .prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES(?,'workspace','epoch',1,1)`)
      .run(sessionId)
    const scope = new JournalSqlScope(journal, sessionId, target.epoch)
    const run = db.createRun({
      objective: 'Seeded report',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: sessionId
    })
    const mailbox = `run:${run.id}`
    const message = db.insertMessage({
      runId: run.id,
      from: 'term_worker',
      to: mailbox,
      subject: 'Worker finished',
      body: 'Seeded completion'
    })
    const observe = (operation_id: string) =>
      readJournalDomainMailObservation(scope, {
        mailbox_handle: mailbox,
        message_id: message.id,
        session_id: sessionId,
        operation_id
      })
    const attempts = () =>
      journal
        .prepare(`SELECT message_id AS id, dispatch_state AS state
      FROM journal_submission_attempts WHERE session_id=? ORDER BY attempt_sequence`)
        .all(sessionId)
    const delivery = new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => db,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: () => ({ sessionId, dispatchId: null }),
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'Worker', agent: null }),
      host: {
        currentFence: () => 1,
        watchJournal: () => () => {},
        withdraw: async () => ({ kind: 'withdrawn' }),
        wakeQueue: () => {},
        observe: async (_sessionId, operationId) => observe(operationId).state,
        observeMail: async (attempt) => readJournalDomainMailObservation(scope, attempt),
        send: async ({ operationId, body, stillOwed }) => {
          if (!stillOwed()) {
            return { kind: 'obsolete' }
          }
          runJournalTransaction(journal, () =>
            applyJournalDomainSubmission(
              journal,
              directory,
              target,
              {
                kind: 'submission',
                input: {
                  clientMessageId: operationId,
                  body,
                  payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, body),
                  fence: 1,
                  origin: 'host',
                  source: { kind: 'agent' },
                  handoverRecorded: true
                }
              },
              {
                identity: {
                  sessionId,
                  workspaceId: 'workspace',
                  hostId: 'host',
                  agent: 'codex',
                  providerHandle: codexProviderHandle(thread)
                }
              },
              savedAt
            )
          )
          const dispatch = (input: ResolveDispatchInput) =>
            runJournalTransaction(journal, () =>
              applyJournalDomainDispatch(journal, target, { kind: 'dispatch', input }, savedAt)
            )
          try {
            await openCodexThread(recipient, { cwd: '/work', resumeThreadId: thread }, null)
          } catch (error) {
            if (
              !(error instanceof AgentSessionAcquisitionRefusal) ||
              error.reason !== 'conversationOpenElsewhere'
            ) {
              throw error
            }
            dispatch({
              clientMessageId: operationId,
              fence: 1,
              state: 'rejected',
              ...agentSessionFailureWords({ kind: error.reason }, { surface: 'rejection' })
            })
            void error.writerReleased?.then(async (released) => {
              if (released) {
                await delivery.onWriterReleased(sessionId, operationId)
              }
            })
            return { kind: 'sent', state: 'rejected' }
          }
          dispatch({
            state: 'accepted',
            clientMessageId: operationId,
            fence: 1,
            providerIdentity: null
          })
          return { kind: 'sent', state: 'accepted' }
        }
      }
    })
    delivery.deliverForHandle(mailbox)
    await vi.waitFor(() => expect(delivery.handingOver(mailbox)).toBe(false))
    const first = db.getStructuredMailSend(mailbox, message.id)?.operation_id
    expect(first).toBeDefined()
    expect(attempts()).toEqual([{ id: first, state: 'rejected' }])
    expect(observe(first!).state).toEqual({
      kind: 'rejected',
      cancelled: false,
      recovered: false,
      writerConflict: true
    })
    expect(db.getMessageById(message.id)?.read).toBe(0)

    expect(await writer.close()).toBe(true)
    await vi.waitFor(() => expect(db.getMessageById(message.id)?.read).toBe(1))
    await delivery.onWriterReleased(sessionId, first!)
    expect(attempts().map(({ state }) => state)).toEqual(['rejected', 'accepted'])
    expect(attempts()[1]?.id).not.toBe(first)
    expect(db.getStructuredMailSend(mailbox, message.id)).toBeUndefined()
  } finally {
    await Promise.all([writer.close(), recipient.close()])
    journal.close()
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

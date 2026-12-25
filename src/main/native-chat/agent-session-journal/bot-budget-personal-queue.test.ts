import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './database/journal-domain-schema'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../agent-session-attachments/agent-session-attachment-claims'
import { applyJournalSqlSendAdmission } from './journal-sql-send-admission'
import { journalDomainQueueRow } from './journal-domain-queue-rows'
import { recordBotBudgetUnavailable, writeBotBudgetPolicy } from './bot-budget-policy'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { encodeAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { JournalWriterCommand } from './writing/journal-writer-command'

it.each([
  ['available', null],
  ['budget_exhausted', 'botBudgetExhausted'],
  ['accounting_unavailable', 'botBudgetAccountingUnavailable']
] as const)(
  'retains idle personal text in the bounded queue only when budget coverage blocks it (%s)',
  (reason, expectedRefusal) => {
    const blocked = expectedRefusal !== null
    const db = new Database(':memory:')
    const now = Date.parse('2026-03-08T12:00:00Z')
    const transaction = <T>(run: () => T): T => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = run()
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    try {
      ensureJournalBotBudgetSchema(db, Date.parse('2026-03-01T00:00:00Z'))
      migrateJournalDomainSchema(db)
      ensureAgentSessionAttachmentClaimTables(db)
      const record = agentSessionRecordFixture(
        agentSessionLeaseFixture({ sessionId: 'session-alpha-1', runtimeFence: 1 })
      )
      db.prepare('INSERT INTO agent_session_records(session_id,record_json) VALUES(?,?)').run(
        'session-alpha-1',
        JSON.stringify(encodeAgentSessionRecord(record))
      )
      db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('session-alpha-1','workspace-1','epoch',10,1)`).run()
      transaction(() => {
        writeBotBudgetPolicy(
          db,
          {
            botId: 'bot',
            enabled: true,
            limitMicrousd: 1_000_000,
            timezone: 'UTC',
            expectedRevision: 0
          },
          now
        )
        if (reason === 'accounting_unavailable') {
          recordBotBudgetUnavailable(db, { botId: 'bot', sourceId: 'worker', now, active: true })
        }
        if (reason === 'budget_exhausted') {
          db.prepare(`INSERT INTO bot_budget_admissions(id,bot_id,session_id,epoch,input_item_id,sequence,admitted_at,provider,model,fence,completed_at,metering_complete)
            VALUES('prior','bot','previous-session','previous-epoch','prior-message',1,?,'claude','claude-sonnet-4-6',1,?,1)`).run(
            now - 1000,
            now
          )
          db.prepare(`INSERT INTO bot_budget_events(provider,source_id,event_id,admission_id,bot_id,occurred_at,model,tokens_json,cost_microusd)
            VALUES('claude','prior-source','prior-event','prior','bot',?,'claude-sonnet-4-6','{}',1000000)`).run(
            now
          )
        }
      })
      const command: JournalWriterCommand & {
        operation: Extract<JournalWriterCommand['operation'], { kind: 'send-admission' }>
      } = {
        target: { sessionId: 'session-alpha-1', epoch: 'epoch', ownerToken: 'owner' },
        facts: {
          identity: {
            sessionId: 'session-alpha-1',
            workspaceId: 'workspace-1',
            hostId: 'local',
            agent: 'claude',
            providerHandle: claudeProviderHandle('source', null)
          },
          botUsageOwner: { kind: 'bot', botId: 'bot', chatSessionId: 'session-alpha-1' },
          send: {
            handle: 'owner',
            record: {
              currentFence: 1,
              ownerObservation: { claimStatus: 'live', unreconciled: false, handoffStage: null }
            },
            child: null,
            handingOver: [],
            continuingUnadmitted: [],
            finalizing: [],
            openedThrough: { epoch: 'epoch', sequence: 10 },
            operationalRevision: 0
          }
        },
        operation: {
          kind: 'send-admission',
          fromPerson: true,
          fromAgent: false,
          deliveryMode: 'queue',
          input: {
            clientMessageId: 'personal',
            fence: 1,
            origin: 'client',
            source: { kind: 'user' },
            handoverRecorded: true,
            payloadFingerprint: 'personal',
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: 'Save this request' }]
            },
            options: { model: 'claude-sonnet-4-6' }
          }
        }
      }
      const reply = transaction(() => applyJournalSqlSendAdmission(db, '', command, now)).value
      if (blocked) {
        expect(reply).toMatchObject({
          kind: 'admitted',
          value: {
            clientMessageId: 'personal',
            queued: { messageId: 'personal', state: 'waiting' }
          }
        })
        expect(journalDomainQueueRow(db, command.target, 'personal')?.card.holdReason).toBeNull()
        expect(
          db
            .prepare(
              "SELECT COUNT(*) AS count FROM bot_budget_admissions WHERE session_id='session-alpha-1'"
            )
            .get()?.count
        ).toBe(0)
        const scheduled: typeof command = {
          ...command,
          operation: {
            ...command.operation,
            fromPerson: false,
            input: {
              ...command.operation.input,
              clientMessageId: 'scheduled',
              origin: 'host',
              body: { ...command.operation.input.body, origin: 'automation-run' }
            }
          }
        }
        expect(() =>
          transaction(() => applyJournalSqlSendAdmission(db, '', scheduled, now))
        ).toThrowError(
          expect.objectContaining({
            refusal: expect.objectContaining({
              code: 'agent_session_operation_invalid',
              details: { reason: expectedRefusal }
            })
          })
        )
        expect(journalDomainQueueRow(db, command.target, 'scheduled')).toBeNull()
      } else {
        expect(reply).toMatchObject({
          kind: 'admitted',
          value: { clientMessageId: 'personal', submission: { dispatchState: 'pending' } }
        })
        expect(journalDomainQueueRow(db, command.target, 'personal')).toBeNull()
      }
    } finally {
      db.close()
    }
  }
)

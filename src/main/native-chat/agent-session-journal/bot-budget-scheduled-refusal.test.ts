import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './database/journal-domain-schema'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainQueueCommand } from './queued-messages/journal-domain-queue-command'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { applyJournalDomainDispatch } from './dispatch/journal-domain-dispatch'
import { journalDomainQueueRow } from './journal-domain-queue-rows'
import { nextJournalDomainQueueCard } from './submissions/journal-domain-submission-consume'
import {
  readBotBudgetStatus,
  recordBotBudgetUnavailable,
  writeBotBudgetPolicy
} from './bot-budget-policy'
import { botBudgetScheduledQueueFailure } from './bot-budget-scheduled-refusal'
import { botBudgetAdmissionRefusal } from '../../../shared/bots/bot-budget-refusal'
import { botBudgetSubmissionStatus } from './bot-budget-admission'
import {
  normalizeBudgetHandoverFailure,
  StructuredAgentSessionBudgetBlocked
} from '../agent-session-wire/delivery/structured-agent-session-budget-wait'
import { StructuredAgentSessionInputNotAdmitted } from '../agent-session-wire/delivery/structured-agent-session-input-admission'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'

it('persists a scheduled budget refusal without replaying it or withdrawing another queued message', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-budget-schedule-'))
  const filename = join(directory, 'journal.sqlite')
  let db = new Database(filename)
  const now = Date.parse('2026-03-08T12:00:00Z')
  const target = { sessionId: 'chat', epoch: 'epoch' }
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
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',10,1)`).run()
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      origin: 'automation-run',
      blocks: [{ type: 'text', text: 'scheduled work' }]
    }
    for (const [messageId, message] of [
      ['scheduled', body],
      ['person', { ...body, origin: undefined }]
    ] as const) {
      transaction(() =>
        applyJournalDomainQueueCommand(
          db,
          directory,
          target,
          { kind: 'queue-insert', input: { messageId, body: message } },
          now
        )
      )
    }
    transaction(() =>
      applyJournalDomainSubmission(
        db,
        directory,
        target,
        {
          kind: 'submission',
          input: {
            clientMessageId: 'send',
            fence: 1,
            origin: 'host',
            handoverRecorded: true,
            queuedMessageId: 'scheduled',
            payloadFingerprint: 'scheduled',
            body,
            options: { model: 'claude-sonnet-4-6' }
          }
        },
        {
          identity: {
            sessionId: 'chat',
            workspaceId: 'workspace',
            hostId: 'local',
            agent: 'claude',
            providerHandle: claudeProviderHandle('source', null)
          },
          botUsageOwner: { kind: 'bot', botId: 'bot', chatSessionId: 'chat' }
        },
        now
      )
    )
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
      recordBotBudgetUnavailable(db, {
        botId: 'bot',
        sourceId: 'unsupported-worker',
        now,
        active: true
      })
    })
    const status = readBotBudgetStatus(db, 'bot', now)
    expect(status.reason).toBe('accounting_unavailable')
    const original = botBudgetAdmissionRefusal(status)
    if (!original) {
      throw new Error('the handover must retain its original budget refusal')
    }
    transaction(() =>
      recordBotBudgetUnavailable(db, {
        botId: 'bot',
        sourceId: 'unsupported-worker',
        now: now + 1,
        active: false
      })
    )
    const refreshed = botBudgetSubmissionStatus(db, target, 'send', now + 86_400_000, undefined, {
      kind: 'bot',
      botId: 'bot',
      chatSessionId: 'chat'
    })
    expect(refreshed?.reason).toBe('available')
    if (!refreshed) {
      throw new Error('the next-day status must remain readable')
    }
    const refusal = normalizeBudgetHandoverFailure(
      body,
      new StructuredAgentSessionBudgetBlocked(refreshed, 'send', original.refusal)
    )
    if (!(refusal instanceof StructuredAgentSessionInputNotAdmitted) || !refusal.outcome) {
      throw new Error('scheduled budget refusal must be a proven unwritten rejection')
    }
    const outcome = refusal.outcome
    transaction(() =>
      applyJournalDomainDispatch(
        db,
        target,
        { kind: 'dispatch', input: { clientMessageId: 'send', fence: 1, ...outcome } },
        now
      )
    )
    const card = journalDomainQueueRow(db, target, 'scheduled')!.card
    expect(card.state).toBe('withdrawn')
    expect(botBudgetScheduledQueueFailure(card)?.refusal).toEqual({
      code: 'agent_session_operation_invalid',
      details: { reason: 'botBudgetAccountingUnavailable' }
    })
    db.close()
    db = new Database(filename)
    transaction(() =>
      writeBotBudgetPolicy(
        db,
        {
          botId: 'bot',
          enabled: false,
          limitMicrousd: 1_000_000,
          timezone: 'UTC',
          expectedRevision: 1
        },
        now + 86_400_000
      )
    )
    expect(journalDomainQueueRow(db, target, 'scheduled')?.card.state).toBe('withdrawn')
    expect(
      nextJournalDomainQueueCard(db, target, {
        now: now + 86_400_000,
        reopenFloor: null,
        automatic: true,
        steer: false
      })
    ).toMatchObject({
      kind: 'selected',
      card: { messageId: 'person', state: 'waiting', holdReason: null }
    })
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

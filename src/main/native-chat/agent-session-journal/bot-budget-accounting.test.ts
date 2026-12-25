import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import { migrateJournalDomainSchema } from './database/journal-domain-schema'
import {
  readBotBudgetStatus,
  writeBotBudgetPolicy,
  recordBotBudgetUnavailable
} from './bot-budget-policy'
import { runJournalSqlCommand } from './writing/journal-sql-command-dispatch'
import { requireBotBudgetAdmission } from './bot-budget-admission'
import { applyJournalDomainDispatch } from './dispatch/journal-domain-dispatch'
import { recordBotBudgetUsage } from './bot-budget-usage-ledger'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { writeJournalDomainCurrentItem } from './items/journal-domain-current-item'
import { ensureAgentSessionAttachmentClaimTables } from '../agent-session-attachments/agent-session-attachment-claims'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { BotBudgetUsageObservation } from '../../../shared/bots/bot-daily-budget'
import { beginBotBudgetHandover, settleBotBudgetGoneAdmissions } from './bot-budget-turn-ownership'
import { botBudgetDay, parseBotBudgetUsd } from '../../../shared/bots/bot-budget-calendar'

it('deduplicates charged usage and preserves the day through policy toggles, restart and DST', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-budget-accounting-'))
  const file = join(directory, 'journal.sqlite')
  let db = new Database(file)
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
    transaction(() =>
      applyJournalDomainSubmission(
        db,
        directory,
        target,
        {
          kind: 'submission',
          input: {
            clientMessageId: 'first',
            fence: 1,
            origin: 'host',
            payloadFingerprint: 'first',
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'work' }] },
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
          botUsageOwner: { kind: 'bot', botId: 'bot-a', chatSessionId: 'chat' }
        },
        now
      )
    )
    transaction(() =>
      writeJournalDomainCurrentItem(db, target, {
        item: {
          itemId: 'turn',
          revision: 0,
          sequence: 12,
          observedAt: now,
          body: {
            kind: 'turn',
            turnId: 'native-turn',
            state: 'running',
            startedAt: now,
            userItemId: agentJournalSubmissionKey('first')
          },
          turnScope: { kind: 'thread' }
        },
        hidden: false,
        ownerFence: 1
      })
    )
    expect(db.prepare('SELECT bot_id,session_id FROM bot_budget_session_owners').all()).toEqual([
      { bot_id: 'bot-a', session_id: 'chat' }
    ])
    const observation: BotBudgetUsageObservation = {
      provider: 'claude',
      sourceId: 'source',
      eventId: 'msg-1',
      turnItemId: 'turn',
      occurredAt: now,
      model: 'claude-sonnet-4-6',
      mode: 'checkpoint',
      resultIndex: 0,
      costMicrousd: 4500,
      complete: true,
      sourceStartsAtZero: true
    }
    transaction(() => recordBotBudgetUsage(db, target, observation))
    transaction(() => recordBotBudgetUsage(db, target, observation))
    const policy = {
      botId: 'bot-a',
      enabled: true,
      limitMicrousd: parseBotBudgetUsd('0.005'),
      timezone: 'America/New_York',
      expectedRevision: 0
    }
    expect(transaction(() => writeBotBudgetPolicy(db, policy, now))).toMatchObject({
      reason: 'available',
      usedMicrousd: 4500,
      dayStartsAt: Date.parse('2026-03-08T05:00:00Z'),
      resetsAt: Date.parse('2026-03-09T04:00:00Z')
    })
    transaction(() =>
      recordBotBudgetUsage(db, target, {
        ...observation,
        eventId: 'result-2',
        resultIndex: 1,
        costMicrousd: 6000
      })
    )
    expect(readBotBudgetStatus(db, 'bot-a', now)).toMatchObject({
      reason: 'budget_exhausted',
      usedMicrousd: 6000
    })
    expect(() =>
      transaction(() =>
        applyJournalDomainDispatch(
          db,
          target,
          {
            kind: 'dispatch',
            input: {
              clientMessageId: 'first',
              fence: 1,
              state: 'pending',
              turnScope: { kind: 'thread' }
            }
          },
          now
        )
      )
    ).toThrow('agent_session_operation_invalid')
    expect(() =>
      requireBotBudgetAdmission(db, {
        owner: { kind: 'bot', botId: 'bot-a', chatSessionId: 'chat' },
        now,
        provider: 'claude',
        model: 'claude-sonnet-4-6'
      })
    ).toThrow('agent_session_operation_invalid')
    db.exec('BEGIN IMMEDIATE')
    await expect(
      runJournalSqlCommand(
        db,
        directory,
        {
          target: { ...target, ownerToken: 'writer' },
          savedAt: now - 86_400_000,
          operation: { kind: 'budget-check', clientMessageId: 'first' },
          facts: {
            identity: {
              sessionId: 'chat',
              workspaceId: 'workspace',
              hostId: 'local',
              agent: 'claude',
              providerHandle: claudeProviderHandle('source', null)
            },
            botUsageOwner: { kind: 'bot', botId: 'bot-a', chatSessionId: 'chat' },
            budgetDecisionAt: now - 86_400_000
          }
        },
        now
      )
    ).resolves.toMatchObject({ value: { reason: 'budget_exhausted', usedMicrousd: 6000 } })
    db.exec('ROLLBACK')
    transaction(() =>
      writeJournalDomainCurrentItem(db, target, {
        item: {
          itemId: 'turn',
          revision: 1,
          sequence: 13,
          observedAt: now + 1,
          body: {
            kind: 'turn',
            turnId: 'native-turn',
            state: 'completed',
            startedAt: now,
            completedAt: now + 1,
            userItemId: agentJournalSubmissionKey('first')
          },
          turnScope: { kind: 'thread' }
        },
        hidden: false,
        ownerFence: 1
      })
    )
    expect(
      transaction(() =>
        writeBotBudgetPolicy(db, { ...policy, enabled: false, expectedRevision: 1 }, now)
      )
    ).toMatchObject({ reason: 'disabled', usedMicrousd: 6000 })
    db.close()
    db = new Database(file)
    expect(
      transaction(() => writeBotBudgetPolicy(db, { ...policy, expectedRevision: 2 }, now))
    ).toMatchObject({ reason: 'budget_exhausted', usedMicrousd: 6000 })
    expect(() =>
      transaction(() => writeBotBudgetPolicy(db, { ...policy, expectedRevision: 1 }, now))
    ).toThrow('Budget policy changed')
    expect(readBotBudgetStatus(db, 'bot-a', Date.parse('2026-03-09T04:00:00Z'))).toMatchObject({
      reason: 'available',
      usedMicrousd: 0
    })
    const tomorrow = Date.parse('2026-03-09T04:00:00Z')
    transaction(() =>
      recordBotBudgetUnavailable(db, {
        botId: 'bot-a',
        sourceId: 'dispatch:unmetered',
        now: tomorrow,
        active: true
      })
    )
    expect(readBotBudgetStatus(db, 'bot-a', tomorrow)).toMatchObject({
      reason: 'accounting_unavailable',
      usedMicrousd: 0,
      incompleteTurns: 1
    })
    expect(readBotBudgetStatus(db, 'unrelated', tomorrow)).toMatchObject({
      reason: 'disabled',
      incompleteTurns: 0
    })
    transaction(() =>
      recordBotBudgetUnavailable(db, {
        botId: 'bot-a',
        sourceId: 'dispatch:unmetered',
        now: tomorrow + 1000,
        active: false
      })
    )
    expect(readBotBudgetStatus(db, 'bot-a', tomorrow + 1000).reason).toBe('accounting_unavailable')
    expect(readBotBudgetStatus(db, 'bot-a', Date.parse('2026-03-10T04:00:00Z')).reason).toBe(
      'available'
    )
    expect(
      db
        .prepare(
          'SELECT starts_at,ends_at FROM bot_budget_days WHERE timezone=? ORDER BY starts_at LIMIT 1'
        )
        .get('America/New_York')
    ).toEqual({
      starts_at: Date.parse('2026-03-08T05:00:00Z'),
      ends_at: Date.parse('2026-03-09T04:00:00Z')
    })
    expect(() => botBudgetDay(now, '+03:00')).toThrow('IANA')
    expect(parseBotBudgetUsd('0.000001')).toBe(1)
    expect(() => parseBotBudgetUsd('0.0000001')).toThrow()
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('retains a closed execution while charging a later handover to a new immutable admission', () => {
  const db = new Database(':memory:')
  const now = Date.parse('2026-03-09T12:00:00Z')
  const target = { sessionId: 'chat', epoch: 'epoch' }
  try {
    ensureJournalBotBudgetSchema(db, 0)
    db.exec('BEGIN IMMEDIATE')
    db.prepare(`INSERT INTO bot_budget_admissions(id,bot_id,session_id,epoch,input_item_id,sequence,fence,admitted_at,completed_at,provider,model,unavailable)
      VALUES('old','bot-a','chat','epoch',?,1,1,?,?,'claude','claude-sonnet-4-6',1)`).run(
      agentJournalSubmissionKey('first'),
      now - 86_400_000,
      now - 86_300_000
    )
    writeBotBudgetPolicy(
      db,
      { botId: 'bot-a', enabled: true, limitMicrousd: 5000, timezone: 'UTC', expectedRevision: 0 },
      now
    )
    expect(readBotBudgetStatus(db, 'bot-a', now).reason).toBe('available')
    beginBotBudgetHandover(db, target, { clientMessageId: 'first', fence: 2 }, 4, now)
    expect(
      db
        .prepare(
          'SELECT id,bot_id,fence,completed_at,unavailable FROM bot_budget_admissions ORDER BY sequence'
        )
        .all()
    ).toEqual([
      { id: 'old', bot_id: 'bot-a', fence: 1, completed_at: now - 86_300_000, unavailable: 1 },
      { id: '["chat","epoch",4]', bot_id: 'bot-a', fence: 2, completed_at: null, unavailable: 0 }
    ])
    expect(readBotBudgetStatus(db, 'bot-a', now)).toMatchObject({
      reason: 'accounting_unavailable',
      incompleteTurns: 1
    })
    settleBotBudgetGoneAdmissions(db, target, 1, now + 1000)
    expect(
      db.prepare('SELECT completed_at FROM bot_budget_admissions WHERE fence=2').get()
    ).toEqual({ completed_at: null })
    settleBotBudgetGoneAdmissions(db, target, 2, now + 2000)
    expect(readBotBudgetStatus(db, 'bot-a', now + 2000).reason).toBe('accounting_unavailable')
    expect(readBotBudgetStatus(db, 'bot-a', now + 86_400_000).reason).toBe('available')
    db.exec('COMMIT')
  } finally {
    db.close()
  }
})

import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import { migrateJournalDomainSchema } from './database/journal-domain-schema'
import { applyJournalDomainGenerationSettlement } from './item-lifecycle/journal-domain-generation-settlement'
import {
  recordBotBudgetUnavailable,
  readBotBudgetStatus,
  writeBotBudgetPolicy
} from './bot-budget-policy'
import { beginBotBudgetHandover, recordBotBudgetAdmission } from './bot-budget-turn-ownership'
import { recordUnmeteredBotBudgetSubmission } from './bot-budget-unmetered-admission'
import { createAgentSessionRecordTablesSql } from './database/journal-database-schema'
import { recordBotBudgetSessionLineage } from './bot-budget-session-lineage'
import { writeAgentSessionStoreRows } from '../../runtime/agent-session/records/agent-session-record-rows'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { encodeAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'

it('uses retained physical exit proof at its observed time and settles only that exact owner fence', () => {
  const db = new Database(':memory:')
  const now = Date.parse('2026-03-08T23:59:00Z')
  const savedAt = Date.parse('2026-03-09T12:00:00Z')
  const target = { sessionId: 'chat', epoch: 'epoch' }
  ensureJournalBotBudgetSchema(db, 0)
  migrateJournalDomainSchema(db)
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',0,99)`).run()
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
    for (const fence of [1, 2, 3]) {
      db.prepare(`INSERT INTO bot_budget_admissions
        (id,bot_id,session_id,epoch,input_item_id,sequence,admitted_at,provider,model,fence)
        VALUES(?,'bot','chat','epoch',?,?,?,'claude',NULL,?)`).run(
        String(fence),
        `input-${fence}`,
        fence,
        now,
        fence
      )
      recordBotBudgetUnavailable(db, {
        botId: 'bot',
        sourceId: 'structured-session:chat',
        incarnation: String(fence),
        now: now + fence,
        active: true
      })
    }
    const settle = (ownerFence: number, observedAt: number) =>
      applyJournalDomainGenerationSettlement(
        db,
        target,
        {
          kind: 'dead-generation-settle',
          input: {
            sessionId: 'chat',
            fence: 99,
            below: 99,
            deathEvidence: null,
            continuingInputs: [],
            finalizingInputs: [],
            budgetExit: { ownerFence, observedAt }
          }
        },
        savedAt
      )
    settle(2, now + 5)
    expect(
      db.prepare('SELECT fence,completed_at FROM bot_budget_admissions ORDER BY fence').all()
    ).toEqual([
      { fence: 1, completed_at: null },
      { fence: 2, completed_at: now + 5 },
      { fence: 3, completed_at: null }
    ])
    expect(
      db
        .prepare("SELECT completed_at FROM bot_budget_unavailable_history WHERE incarnation='2'")
        .get()
    ).toEqual({ completed_at: now + 5 })
    expect(db.prepare('SELECT incarnation,completed_at FROM bot_budget_unavailable').get()).toEqual(
      { incarnation: '3', completed_at: null }
    )
    settle(3, now + 8)
    expect(
      db.prepare('SELECT completed_at FROM bot_budget_admissions WHERE fence=1').get()
    ).toEqual({ completed_at: null })
    expect(
      db
        .prepare("SELECT completed_at FROM bot_budget_unavailable_history WHERE incarnation='1'")
        .get()
    ).toEqual({ completed_at: null })
    expect(readBotBudgetStatus(db, 'bot', savedAt).reason).toBe('accounting_unavailable')
    settle(1, now + 4)
    expect(readBotBudgetStatus(db, 'bot', savedAt).reason).toBe('available')
    expect(readBotBudgetStatus(db, 'bot', now + 10).reason).toBe('accounting_unavailable')
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
})

it('consumes a persisted exact exit certificate without requiring a matching visible child or UI settlement', () => {
  const db = new Database(':memory:')
  const now = Date.parse('2026-03-08T12:00:00Z')
  const sessionId = 'session-alpha'
  ensureJournalBotBudgetSchema(db, 0)
  db.exec(createAgentSessionRecordTablesSql())
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const fence of [1, 2]) {
      db.prepare(`INSERT INTO bot_budget_admissions
        (id,bot_id,session_id,epoch,input_item_id,sequence,admitted_at,provider,model,fence)
        VALUES(?,'bot',?,'old-epoch',?,?,?,'claude',NULL,?)`).run(
        String(fence),
        sessionId,
        `input-${fence}`,
        fence,
        now,
        fence
      )
      recordBotBudgetUnavailable(db, {
        botId: 'bot',
        sourceId: `structured-session:${sessionId}`,
        incarnation: String(fence),
        now: now + fence,
        active: true
      })
    }
    for (const kind of ['kill-delivered', 'exit-observed'] as const) {
      const record = agentSessionRecordFixture(
        agentSessionLeaseFixture({
          sessionId,
          runtimeFence: 99,
          claimStatus: 'released',
          ownerProcess: null,
          reservedSpawnToken: null,
          deathEvidence: { kind, ownerFence: 1, observedAt: now + 3, detail: 'certified child' }
        })
      )
      const upsert: [string, string][] = [
        [sessionId, JSON.stringify(encodeAgentSessionRecord(record))]
      ]
      writeAgentSessionStoreRows(db, {
        records: { upsert, remove: [] },
        operations: { upsert: [], remove: [] },
        retiredClaimKeys: null,
        sessionTabs: null,
        pastConversations: []
      })
      recordBotBudgetSessionLineage(db, upsert)
      expect(
        db.prepare('SELECT fence,completed_at FROM bot_budget_admissions ORDER BY fence').all()
      ).toEqual([
        { fence: 1, completed_at: kind === 'exit-observed' ? now + 3 : null },
        { fence: 2, completed_at: null }
      ])
    }
    expect(
      db.prepare('SELECT incarnation,completed_at FROM bot_budget_unavailable_history').get()
    ).toEqual({ incarnation: '1', completed_at: now + 3 })
    expect(db.prepare('SELECT incarnation,completed_at FROM bot_budget_unavailable').get()).toEqual(
      { incarnation: '2', completed_at: null }
    )
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
})

it('binds the first handover to its physical fence and retains an older execution when another takes over', () => {
  const db = new Database(':memory:')
  const now = Date.parse('2026-03-08T12:00:00Z')
  const target = { sessionId: 'chat', epoch: 'epoch' }
  ensureJournalBotBudgetSchema(db, 0)
  migrateJournalDomainSchema(db)
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',0,9)`).run()
    const owner = {
      kind: 'bot' as const,
      botId: 'bot',
      chatSessionId: 'chat',
      unmeteredSources: ['bot-owner:aux']
    }
    recordBotBudgetAdmission(db, {
      ...target,
      sequence: 1,
      fence: 0,
      messageId: 'first',
      now,
      owner,
      provider: 'claude',
      model: null
    })
    recordUnmeteredBotBudgetSubmission(db, 'chat', owner, now)
    expect(db.prepare('SELECT fence FROM bot_budget_admissions').get()).toEqual({ fence: -1 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM bot_budget_unavailable').get()).toEqual({ n: 0 })
    beginBotBudgetHandover(db, target, { clientMessageId: 'first', fence: 1 }, 2, now + 1, {
      handover: null,
      submission: { botUsageOwner: owner }
    })
    expect(db.prepare('SELECT fence FROM bot_budget_admissions').get()).toEqual({ fence: 1 })
    beginBotBudgetHandover(db, target, { clientMessageId: 'first', fence: 2 }, 3, now + 2, {
      handover: { fence: 1 },
      submission: { botUsageOwner: owner }
    })
    const settle = (ownerFence: number, observedAt: number) =>
      applyJournalDomainGenerationSettlement(
        db,
        target,
        {
          kind: 'dead-generation-settle',
          input: {
            sessionId: 'chat',
            fence: 9,
            below: 9,
            deathEvidence: null,
            continuingInputs: [],
            finalizingInputs: [],
            budgetExit: { ownerFence, observedAt }
          }
        },
        now + 100
      )
    recordBotBudgetAdmission(db, {
      ...target,
      sequence: 4,
      fence: 1,
      messageId: 'second',
      now: now + 2,
      owner,
      provider: 'claude',
      model: null
    })
    settle(1, now + 3)
    expect(
      db
        .prepare(
          "SELECT fence,completed_at FROM bot_budget_admissions WHERE input_item_id NOT LIKE '%second%' ORDER BY fence"
        )
        .all()
    ).toEqual([
      { fence: 1, completed_at: now + 3 },
      { fence: 2, completed_at: null }
    ])
    expect(
      db
        .prepare(
          "SELECT fence,unavailable,completed_at FROM bot_budget_admissions WHERE input_item_id LIKE '%second%'"
        )
        .get()
    ).toEqual({ fence: -1, unavailable: 0, completed_at: null })
    expect(db.prepare('SELECT incarnation,completed_at FROM bot_budget_unavailable').get()).toEqual(
      { incarnation: '2', completed_at: null }
    )
    expect(
      db.prepare('SELECT incarnation,completed_at FROM bot_budget_unavailable_history').get()
    ).toEqual({ incarnation: '1', completed_at: now + 3 })
    beginBotBudgetHandover(db, target, { clientMessageId: 'second', fence: 3 }, 5, now + 4, {
      handover: null,
      submission: { botUsageOwner: owner }
    })
    settle(2, now + 5)
    expect(
      db
        .prepare(
          "SELECT fence,completed_at FROM bot_budget_admissions WHERE input_item_id LIKE '%second%'"
        )
        .get()
    ).toEqual({ fence: 3, completed_at: null })
    settle(3, now + 6)
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM bot_budget_admissions WHERE completed_at IS NULL').get()
    ).toEqual({ n: 0 })
    expect(db.prepare('SELECT completed_at FROM bot_budget_unavailable').get()).toEqual({
      completed_at: now + 6
    })
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
})

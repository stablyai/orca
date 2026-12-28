import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import {
  recordBotBudgetUnavailable,
  readBotBudgetStatus,
  writeBotBudgetPolicy
} from './bot-budget-policy'
import { botBudgetSubmissionStatus, requireBotBudgetAdmission } from './bot-budget-admission'
import { recordUnmeteredBotBudgetSubmission } from './bot-budget-unmetered-admission'
import { applyJournalSqlMaintenance } from './journal-sql-maintenance'

it('refuses direct native work by durable origin and carries resumed unmetered coverage across midnight', () => {
  const db = new Database(':memory:')
  const now = Date.parse('2026-03-08T23:59:00Z')
  const owner = { kind: 'unknown', reason: 'worker', dispatchId: 'worker' } as const
  const policy = {
    botId: 'bot-a',
    enabled: true,
    limitMicrousd: 5000,
    timezone: 'UTC',
    expectedRevision: 0
  }
  try {
    ensureJournalBotBudgetSchema(db, 0)
    db.exec('BEGIN IMMEDIATE')
    writeBotBudgetPolicy(db, policy, now)
    expect(
      recordBotBudgetUnavailable(db, {
        botId: 'bot-a',
        sourceId: 'dispatch:worker',
        now,
        active: false
      })
    ).toBe(true)
    expect(readBotBudgetStatus(db, 'bot-a', now)).toMatchObject({
      reason: 'available',
      incompleteTurns: 0
    })
    expect(() =>
      requireBotBudgetAdmission(db, {
        owner,
        sessionId: 'worker-chat',
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        now
      })
    ).toThrow('agent_session_operation_invalid')
    expect(
      botBudgetSubmissionStatus(
        db,
        { sessionId: 'worker-chat', epoch: 'epoch' },
        'send',
        now,
        undefined,
        owner
      )
    ).toMatchObject({ botId: 'bot-a', reason: 'accounting_unavailable' })
    expect(
      botBudgetSubmissionStatus(
        db,
        { sessionId: 'human-chat', epoch: 'epoch' },
        'send',
        now,
        undefined,
        { kind: 'unknown', reason: 'worker', dispatchId: 'unrelated' }
      )
    ).toBeNull()
    writeBotBudgetPolicy(db, { ...policy, enabled: false, expectedRevision: 1 }, now)
    recordUnmeteredBotBudgetSubmission(db, 'worker-chat', owner, now + 1000, 1)
    expect(db.prepare('SELECT bot_id,session_id FROM bot_budget_session_owners').all()).toEqual([
      { bot_id: 'bot-a', session_id: 'worker-chat' }
    ])
    const tomorrow = Date.parse('2026-03-09T00:00:00Z')
    writeBotBudgetPolicy(db, { ...policy, expectedRevision: 2 }, tomorrow)
    expect(readBotBudgetStatus(db, 'bot-a', tomorrow)).toMatchObject({
      reason: 'accounting_unavailable',
      incompleteTurns: 1,
      usedMicrousd: 0
    })
    recordBotBudgetUnavailable(db, {
      botId: 'bot-a',
      sourceId: 'structured-session:worker-chat',
      incarnation: '1',
      now: tomorrow + 1000,
      active: false
    })
    expect(readBotBudgetStatus(db, 'bot-a', tomorrow + 2000).reason).toBe('accounting_unavailable')
    expect(readBotBudgetStatus(db, 'bot-a', Date.parse('2026-03-10T00:00:00Z')).reason).toBe(
      'available'
    )
    expect(
      botBudgetSubmissionStatus(
        db,
        { sessionId: 'worker-chat', epoch: 'epoch' },
        'later',
        Date.parse('2026-03-10T00:00:00Z'),
        undefined,
        { kind: 'unknown', reason: 'lineage' }
      )
    ).toMatchObject({ botId: 'bot-a', reason: 'accounting_unavailable' })
    db.exec('COMMIT')
  } finally {
    db.close()
  }
})

it('checks physical source owners atomically before opening only disabled-owner coverage at the reserved fence', () => {
  const db = new Database(':memory:')
  const now = Date.parse('2026-03-08T12:00:00Z')
  ensureJournalBotBudgetSchema(db, 0)
  db.exec('BEGIN IMMEDIATE')
  try {
    const owner = {
      kind: 'unknown' as const,
      reason: 'worker' as const,
      unmeteredSources: ['bot-owner:bot']
    }
    const begin = (
      sessionId: string,
      fence: number,
      captured:
        | typeof owner
        | { kind: 'none' }
        | { kind: 'bot'; botId: string; chatSessionId: string }
    ) =>
      applyJournalSqlMaintenance(db, {
        kind: 'bot-budget-source-begin',
        input: { sessionId, fence, owner: captured, observedAt: now }
      })
    expect(begin('worker', 1, owner)).toEqual({ kind: 'bot-budget-source-begin', botIds: ['bot'] })
    expect(begin('worker', 1, owner)).toEqual({ kind: 'bot-budget-source-begin', botIds: [] })
    expect(
      db
        .prepare('SELECT bot_id,source_id,incarnation,completed_at FROM bot_budget_unavailable')
        .get()
    ).toEqual({
      bot_id: 'bot',
      source_id: 'structured-session:worker',
      incarnation: '1',
      completed_at: null
    })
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
    expect(() => begin('worker', 2, owner)).toThrow('agent_session_operation_invalid')
    expect(db.prepare('SELECT incarnation FROM bot_budget_unavailable').get()).toEqual({
      incarnation: '1'
    })
    expect(begin('ordinary-human', 1, { kind: 'none' })).toEqual({
      kind: 'bot-budget-source-begin',
      botIds: []
    })
    expect(
      begin('qualified-home', 1, { kind: 'bot', botId: 'bot', chatSessionId: 'qualified-home' })
    ).toEqual({ kind: 'bot-budget-source-begin', botIds: [] })
    expect(() =>
      begin('mixed-owners', 2, {
        ...owner,
        unmeteredSources: ['bot-owner:disabled', 'bot-owner:bot']
      })
    ).toThrow('agent_session_operation_invalid')
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM bot_budget_session_owners WHERE session_id='mixed-owners'"
        )
        .get()
    ).toEqual({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM bot_budget_unavailable').get()).toEqual({ n: 1 })
    recordBotBudgetUnavailable(db, {
      botId: 'bot',
      sourceId: 'structured-session:worker',
      incarnation: '1',
      active: false,
      neverStarted: true,
      now: now + 1
    })
    expect(readBotBudgetStatus(db, 'bot', now + 2).reason).toBe('available')
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
})

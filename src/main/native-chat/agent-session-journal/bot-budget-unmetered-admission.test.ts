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

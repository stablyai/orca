import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import {
  recordBotBudgetUnavailable,
  readBotBudgetStatus,
  writeBotBudgetPolicy
} from './bot-budget-policy'
import { requireBotBudgetAdmission } from './bot-budget-admission'
import { applyJournalBotBudgetMaintenance } from './journal-bot-budget-maintenance'
import { settleBotBudgetSourceGeneration } from './bot-budget-coverage-observation'

it('keeps certified ends monotonic per incarnation and preserves debt while allowing qualified work after its local day', () => {
  const db = new Database(':memory:')
  const now = Date.parse('2026-03-08T23:59:00Z')
  const tomorrow = Date.parse('2026-03-09T04:00:00Z')
  ensureJournalBotBudgetSchema(db, 0)
  db.exec('BEGIN IMMEDIATE')
  try {
    writeBotBudgetPolicy(
      db,
      {
        botId: 'bot',
        enabled: true,
        limitMicrousd: 1_000_000,
        timezone: 'America/Sao_Paulo',
        expectedRevision: 0
      },
      now
    )
    const source = { botId: 'bot', sourceId: 'structured-session:chat', incarnation: '1' }
    recordBotBudgetUnavailable(db, { ...source, now, active: false, neverStarted: true })
    const admit = (
      at: number,
      owner:
        | { kind: 'bot'; botId: string; chatSessionId: string }
        | { kind: 'unknown'; reason: 'worker' }
    ) =>
      requireBotBudgetAdmission(db, {
        owner,
        sessionId: 'chat',
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        now: at
      })
    const owner = { kind: 'bot', botId: 'bot', chatSessionId: 'chat' } as const
    expect(() => admit(now, owner)).not.toThrow()
    expect(() => admit(now, { kind: 'unknown', reason: 'worker' })).toThrow()
    recordBotBudgetUnavailable(db, { ...source, incarnation: '2', now: now + 1, active: true })
    recordBotBudgetUnavailable(db, { ...source, incarnation: '2', now: now + 3, active: false })
    recordBotBudgetUnavailable(db, { ...source, incarnation: '2', now: now + 2, active: true })
    recordBotBudgetUnavailable(db, { ...source, incarnation: '2', now: tomorrow, active: true })
    expect(readBotBudgetStatus(db, 'bot', now + 4).reason).toBe('accounting_unavailable')
    applyJournalBotBudgetMaintenance(db, {
      kind: 'bot-budget-unavailable-end',
      sourceId: 'terminal:late',
      now: now + 10
    })
    recordBotBudgetUnavailable(db, {
      botId: 'bot',
      sourceId: 'terminal:late',
      now: now + 5,
      active: true
    })
    expect(
      db
        .prepare(
          "SELECT started_at,completed_at FROM bot_budget_unavailable WHERE source_id='terminal:late'"
        )
        .get()
    ).toEqual({ started_at: now + 5, completed_at: now + 10 })
    expect(readBotBudgetStatus(db, 'bot', tomorrow).reason).toBe('available')
    expect(() => admit(tomorrow, owner)).not.toThrow()
    expect(() => admit(tomorrow, { kind: 'unknown', reason: 'worker' })).toThrow()
    recordBotBudgetUnavailable(db, { ...source, incarnation: '3', now: tomorrow + 1, active: true })
    recordBotBudgetUnavailable(db, {
      ...source,
      incarnation: '2',
      now: tomorrow + 2,
      active: false
    })
    expect(readBotBudgetStatus(db, 'bot', tomorrow + 3).reason).toBe('accounting_unavailable')
    recordBotBudgetUnavailable(db, {
      ...source,
      incarnation: '3',
      now: tomorrow + 4,
      active: false
    })
    recordBotBudgetUnavailable(db, { ...source, incarnation: '2', now: tomorrow + 5, active: true })
    settleBotBudgetSourceGeneration(db, 'chat', 2, tomorrow + 6)
    expect(
      db
        .prepare(
          "SELECT incarnation,started_at,completed_at FROM bot_budget_unavailable WHERE source_id='structured-session:chat'"
        )
        .get()
    ).toEqual({
      incarnation: '3',
      started_at: tomorrow + 1,
      completed_at: tomorrow + 4
    })
    expect(readBotBudgetStatus(db, 'bot', Date.parse('2026-03-10T04:00:00Z')).reason).toBe(
      'available'
    )
    expect(readBotBudgetStatus(db, 'bot', now + 4).reason).toBe('accounting_unavailable')
    const overlapping = { botId: 'bot', sourceId: 'structured-session:overlapping' }
    recordBotBudgetUnavailable(db, { ...overlapping, incarnation: '1', now, active: true })
    recordBotBudgetUnavailable(db, { ...overlapping, incarnation: '2', now: now + 1, active: true })
    recordBotBudgetUnavailable(db, {
      ...overlapping,
      incarnation: '2',
      now: now + 2,
      active: false
    })
    expect(
      applyJournalBotBudgetMaintenance(db, { kind: 'bot-budget-active-sources', botId: 'bot' })
    ).toEqual({ kind: 'bot-budget-active-sources', sourceIds: [overlapping.sourceId] })
    expect(readBotBudgetStatus(db, 'bot', Date.parse('2026-03-10T04:00:00Z')).reason).toBe(
      'accounting_unavailable'
    )
    applyJournalBotBudgetMaintenance(db, {
      kind: 'bot-budget-unavailable-end',
      sourceId: overlapping.sourceId,
      incarnation: '1',
      now: now + 3
    })
    expect(
      applyJournalBotBudgetMaintenance(db, { kind: 'bot-budget-active-sources', botId: 'bot' })
    ).toEqual({ kind: 'bot-budget-active-sources', sourceIds: [] })
    expect(readBotBudgetStatus(db, 'bot', Date.parse('2026-03-10T04:00:00Z')).reason).toBe(
      'available'
    )
    expect(
      db
        .prepare('SELECT completed_at FROM bot_budget_unavailable WHERE source_id=?')
        .get(overlapping.sourceId)
    ).toEqual({ completed_at: now + 2 })
    const remote = { botId: 'bot', sourceId: 'remote-task:task:key' }
    recordBotBudgetUnavailable(db, { ...remote, incarnation: '1', now, active: true })
    recordBotBudgetUnavailable(db, { ...remote, incarnation: '2', now: now + 1, active: true })
    applyJournalBotBudgetMaintenance(db, {
      kind: 'bot-budget-unavailable-end',
      sourceId: remote.sourceId,
      throughIncarnation: 2,
      now: now + 2
    })
    recordBotBudgetUnavailable(db, { ...remote, incarnation: '1', now: tomorrow, active: true })
    expect(readBotBudgetStatus(db, 'bot', Date.parse('2026-03-10T04:00:00Z')).reason).toBe(
      'available'
    )
    recordBotBudgetUnavailable(db, {
      ...remote,
      incarnation: '3',
      now: tomorrow + 10,
      active: true
    })
    applyJournalBotBudgetMaintenance(db, {
      kind: 'bot-budget-unavailable-end',
      sourceId: remote.sourceId,
      throughIncarnation: 2,
      now: tomorrow + 11
    })
    expect(
      db
        .prepare('SELECT incarnation,completed_at FROM bot_budget_unavailable WHERE source_id=?')
        .get(remote.sourceId)
    ).toEqual({ incarnation: '3', completed_at: null })
    const delayed = { botId: 'bot', sourceId: 'structured-session:delayed' }
    recordBotBudgetUnavailable(db, { ...delayed, incarnation: '1', now, active: true })
    recordBotBudgetUnavailable(db, { ...delayed, incarnation: '1', now: now + 2, active: false })
    expect(
      recordBotBudgetUnavailable(db, { ...delayed, incarnation: '2', now: now + 1, active: true })
    ).toBe(true)
    expect(
      db
        .prepare('SELECT incarnation,completed_at FROM bot_budget_unavailable WHERE source_id=?')
        .get(delayed.sourceId)
    ).toEqual({ incarnation: '2', completed_at: null })
    const late = { botId: 'bot', sourceId: 'structured-session:late-owner' }
    applyJournalBotBudgetMaintenance(db, {
      kind: 'bot-budget-unavailable-end',
      sourceId: late.sourceId,
      incarnation: '1',
      now: now + 2
    })
    recordBotBudgetUnavailable(db, { ...late, incarnation: '2', now: now + 3, active: true })
    recordBotBudgetUnavailable(db, { ...late, incarnation: '1', now, active: true })
    expect(
      db
        .prepare(
          'SELECT incarnation,started_at,completed_at FROM bot_budget_unavailable_history WHERE source_id=?'
        )
        .get(late.sourceId)
    ).toEqual({ incarnation: '1', started_at: now, completed_at: now + 2 })
    expect(
      db
        .prepare('SELECT incarnation,completed_at FROM bot_budget_unavailable WHERE source_id=?')
        .get(late.sourceId)
    ).toEqual({ incarnation: '2', completed_at: null })
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
})

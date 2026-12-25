import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import {
  recordBotBudgetUnavailable,
  readBotBudgetStatus,
  writeBotBudgetPolicy
} from './bot-budget-policy'

const startedAt = Date.parse('2026-03-08T23:58:00Z')
const exitedAt = Date.parse('2026-03-08T23:58:30Z')
const nextDay = Date.parse('2026-03-09T00:00:10Z')

function database() {
  const db = new Database(':memory:')
  ensureJournalBotBudgetSchema(db, 0)
  db.exec('BEGIN IMMEDIATE')
  writeBotBudgetPolicy(
    db,
    { botId: 'bot', enabled: true, limitMicrousd: 1_000_000, timezone: 'UTC', expectedRevision: 0 },
    startedAt
  )
  return db
}

it('lets an exact certified exit close coverage despite a later active observation arriving first', () => {
  const db = database()
  const source = { botId: 'bot', sourceId: 'structured-session:chat', incarnation: '1' }
  try {
    recordBotBudgetUnavailable(db, { ...source, active: true, now: startedAt })
    recordBotBudgetUnavailable(db, { ...source, active: true, now: nextDay })
    recordBotBudgetUnavailable(db, { ...source, active: false, now: exitedAt })
    expect(db.prepare('SELECT started_at,completed_at FROM bot_budget_unavailable').get()).toEqual({
      started_at: startedAt,
      completed_at: exitedAt
    })
    expect(readBotBudgetStatus(db, 'bot', nextDay).reason).toBe('available')
    expect(readBotBudgetStatus(db, 'bot', exitedAt).reason).toBe('accounting_unavailable')
    recordBotBudgetUnavailable(db, { ...source, active: true, now: nextDay + 1 })
    expect(readBotBudgetStatus(db, 'bot', nextDay + 1).reason).toBe('available')
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
})

it('collapses certified never-started intervals after archival and after an earlier close', () => {
  const db = database()
  const source = { botId: 'bot', sourceId: 'remote-task:task:key' }
  try {
    recordBotBudgetUnavailable(db, { ...source, incarnation: '1', active: true, now: startedAt })
    recordBotBudgetUnavailable(db, {
      ...source,
      incarnation: '2',
      active: true,
      now: startedAt + 1
    })
    recordBotBudgetUnavailable(db, {
      ...source,
      incarnation: '1',
      active: false,
      neverStarted: true,
      now: nextDay
    })
    expect(
      db.prepare('SELECT started_at,completed_at FROM bot_budget_unavailable_history').get()
    ).toEqual({ started_at: startedAt, completed_at: startedAt })
    recordBotBudgetUnavailable(db, { ...source, incarnation: '2', active: false, now: nextDay + 1 })
    recordBotBudgetUnavailable(db, {
      ...source,
      incarnation: '2',
      active: false,
      neverStarted: true,
      now: nextDay + 2
    })
    expect(db.prepare('SELECT started_at,completed_at FROM bot_budget_unavailable').get()).toEqual({
      started_at: startedAt + 1,
      completed_at: startedAt + 1
    })
    expect(readBotBudgetStatus(db, 'bot', nextDay + 3)).toMatchObject({
      reason: 'available',
      incompleteTurns: 0
    })
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
})

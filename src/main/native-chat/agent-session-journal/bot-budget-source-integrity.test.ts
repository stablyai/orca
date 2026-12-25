import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { ensureJournalBotBudgetSchema } from './database/journal-bot-budget-schema'
import { recordBotBudgetCheckpoint } from './bot-budget-checkpoint-ledger'
import { recordBotBudgetCumulative, recordBotBudgetMeterState } from './bot-budget-usage-ledger'
import { botBudgetSubmissionStatus } from './bot-budget-admission'
import { writeBotBudgetPolicy } from './bot-budget-policy'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { BotBudgetAdmission } from './bot-budget-turn-ownership'
import type {
  BotBudgetTokenCounts,
  BotBudgetUsageObservation
} from '../../../shared/bots/bot-daily-budget'

function database() {
  const db = new Database(':memory:')
  ensureJournalBotBudgetSchema(db, 0)
  db.prepare(`INSERT INTO bot_budget_admissions(id,bot_id,session_id,epoch,input_item_id,sequence,admitted_at,provider,model,fence)
    VALUES('a','bot-a','chat','epoch',?,1,0,'claude','claude-sonnet-4-6',1),
      ('b','bot-b','chat','epoch',?,2,0,'codex','gpt-5',1)`).run(
    agentJournalSubmissionKey('input-a'),
    agentJournalSubmissionKey('input-b')
  )
  db.exec('BEGIN IMMEDIATE')
  return db
}

const owner: BotBudgetAdmission = {
  id: 'a',
  botId: 'bot-a',
  provider: 'claude',
  model: 'claude-sonnet-4-6'
}

it('requires a proven fresh source or a durable baseline owned by the charged bot before dispatch', () => {
  const db = database()
  const now = Date.parse('2026-03-08T12:00:00Z')
  const target = { sessionId: 'chat', epoch: 'epoch' }
  try {
    writeBotBudgetPolicy(
      db,
      {
        botId: 'bot-a',
        enabled: true,
        limitMicrousd: 5_000_000,
        timezone: 'UTC',
        expectedRevision: 0
      },
      now
    )
    expect(
      botBudgetSubmissionStatus(db, target, 'input-a', now, {
        provider: 'claude',
        sourceId: 'resumed'
      })?.reason
    ).toBe('accounting_unavailable')
    expect(
      botBudgetSubmissionStatus(db, target, 'input-a', now, {
        provider: 'claude',
        sourceId: 'fresh',
        startsAtZero: true
      })?.reason
    ).toBe('available')
    recordBotBudgetCheckpoint(
      db,
      { ...owner, id: 'b', botId: 'bot-b' },
      {
        provider: 'claude',
        mode: 'checkpoint',
        sourceId: 'fresh',
        eventId: 'result',
        turnItemId: 'turn',
        occurredAt: now,
        model: 'claude-sonnet-4-6',
        costMicrousd: 100,
        resultIndex: 0,
        complete: true,
        sourceStartsAtZero: true
      }
    )
    expect(
      botBudgetSubmissionStatus(db, target, 'input-a', now, {
        provider: 'claude',
        sourceId: 'fresh',
        startsAtZero: true
      })?.reason
    ).toBe('accounting_unavailable')
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
})

it('requires usage after the latest request marker before certifying turn completeness', () => {
  const db = database()
  const admission = { ...owner, provider: 'codex', model: 'gpt-5' }
  const tokens = { input: 100, cachedInput: 10, output: 10, cacheWrite: 0, cacheWrite1h: 0 }
  const observation: Extract<BotBudgetUsageObservation, { mode: 'cumulative' }> = {
    provider: 'codex',
    mode: 'cumulative',
    sourceId: 'thread',
    eventId: 'first',
    turnItemId: 'turn',
    occurredAt: 100,
    model: 'gpt-5',
    tokens,
    lastTokens: tokens,
    complete: false,
    sourceStartsAtZero: true
  }
  const marker: Extract<BotBudgetUsageObservation, { mode: 'incomplete' }> = {
    provider: 'codex',
    mode: 'incomplete',
    sourceId: 'thread',
    eventId: 'new-request',
    turnItemId: 'turn',
    occurredAt: 100,
    model: 'gpt-5'
  }
  const complete = () =>
    db.prepare('SELECT metering_complete FROM bot_budget_admissions WHERE id=?').get('a')
  try {
    recordBotBudgetCumulative(db, admission, observation)
    recordBotBudgetMeterState(db, admission, marker)
    recordBotBudgetMeterState(db, admission, { ...marker, mode: 'complete', eventId: 'premature' })
    expect(complete()).toEqual({ metering_complete: 0 })
    recordBotBudgetCumulative(db, admission, {
      ...observation,
      eventId: 'second',
      tokens: { input: 200, cachedInput: 20, output: 20, cacheWrite: 0, cacheWrite1h: 0 }
    })
    recordBotBudgetMeterState(db, admission, { ...marker, mode: 'complete', eventId: 'finished' })
    expect(complete()).toEqual({ metering_complete: 1 })
    recordBotBudgetMeterState(db, admission, marker)
    expect(complete()).toEqual({ metering_complete: 1 })
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
})

it('rejects a changed checkpoint replay and never lowers its accepted cumulative baseline', () => {
  const db = database()
  const checkpoint: Extract<BotBudgetUsageObservation, { mode: 'checkpoint' }> = {
    provider: 'claude',
    mode: 'checkpoint',
    sourceId: 'claude',
    eventId: 'result-0',
    turnItemId: 'turn',
    occurredAt: 100,
    model: 'claude-sonnet-4-6',
    costMicrousd: 100,
    resultIndex: 0,
    complete: true,
    sourceStartsAtZero: true
  }
  try {
    recordBotBudgetCheckpoint(db, owner, checkpoint)
    recordBotBudgetCheckpoint(db, owner, { ...checkpoint, occurredAt: 110 })
    expect(db.prepare('SELECT unavailable FROM bot_budget_admissions WHERE id=?').get('a')).toEqual(
      { unavailable: 0 }
    )
    recordBotBudgetCheckpoint(db, owner, { ...checkpoint, costMicrousd: 200 })
    expect(db.prepare('SELECT unavailable FROM bot_budget_admissions WHERE id=?').get('a')).toEqual(
      { unavailable: 1 }
    )
    expect(
      db.prepare('SELECT COUNT(*) AS count,SUM(cost_microusd) AS cost FROM bot_budget_events').get()
    ).toEqual({ count: 1, cost: 100 })
    recordBotBudgetCheckpoint(db, owner, {
      ...checkpoint,
      eventId: 'regressed',
      resultIndex: 1,
      costMicrousd: 50,
      occurredAt: 120
    })
    expect(
      db.prepare('SELECT cost_microusd,result_index,observed_at FROM bot_budget_checkpoints').get()
    ).toEqual({ cost_microusd: 100, result_index: 0, observed_at: 100 })
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
})

it('keeps cumulative usage bound to its original bot and refuses stale baseline replacements', () => {
  const db = database()
  const tokens: BotBudgetTokenCounts = {
    input: 100,
    cachedInput: 10,
    output: 10,
    cacheWrite: 0,
    cacheWrite1h: 0
  }
  const observation: Extract<BotBudgetUsageObservation, { mode: 'cumulative' }> = {
    provider: 'codex',
    mode: 'cumulative',
    sourceId: 'thread',
    eventId: 'first',
    turnItemId: 'turn',
    occurredAt: 100,
    model: 'gpt-5',
    tokens,
    lastTokens: tokens,
    complete: true,
    sourceStartsAtZero: true
  }
  const source = () =>
    db.prepare('SELECT bot_id,observed_at,totals_json FROM bot_budget_sources').get()
  try {
    recordBotBudgetCumulative(db, { ...owner, provider: 'codex', model: 'gpt-5' }, observation)
    recordBotBudgetCumulative(
      db,
      { id: 'b', botId: 'bot-b', provider: 'codex', model: 'gpt-5' },
      {
        ...observation,
        eventId: 'foreign',
        occurredAt: 200,
        tokens: { ...tokens, input: 150 },
        lastTokens: { ...tokens, input: 50 }
      }
    )
    expect(source()).toEqual({
      bot_id: 'bot-a',
      observed_at: 100,
      totals_json: '{"input":100,"cachedInput":10,"output":10,"cacheWrite":0,"cacheWrite1h":0}'
    })
    expect(db.prepare('SELECT unavailable FROM bot_budget_admissions WHERE id=?').get('b')).toEqual(
      { unavailable: 1 }
    )
    recordBotBudgetCumulative(db, owner, {
      ...observation,
      eventId: 'stale',
      occurredAt: 50,
      tokens: { ...tokens, input: 110 },
      lastTokens: { input: 10, cachedInput: 0, output: 0, cacheWrite: 0, cacheWrite1h: 0 }
    })
    expect(source()).toEqual({
      bot_id: 'bot-a',
      observed_at: 100,
      totals_json: '{"input":100,"cachedInput":10,"output":10,"cacheWrite":0,"cacheWrite1h":0}'
    })
    recordBotBudgetCumulative(db, owner, {
      ...observation,
      eventId: 'next',
      occurredAt: 250,
      tokens: { input: 120, cachedInput: 12, output: 12, cacheWrite: 0, cacheWrite1h: 0 },
      lastTokens: { input: 20, cachedInput: 2, output: 2, cacheWrite: 0, cacheWrite1h: 0 }
    })
    expect(
      db
        .prepare('SELECT tokens_json FROM bot_budget_events WHERE event_id=?')
        .get('["thread","next"]')
    ).toEqual({
      tokens_json: '{"input":20,"cachedInput":2,"cacheWrite":0,"cacheWrite1h":0,"output":2}'
    })
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
})

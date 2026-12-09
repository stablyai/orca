import type Database from '../../sqlite/sync-database'
import type {
  BotBudgetUsageObservation,
  BotBudgetTokenCounts
} from '../../../shared/bots/bot-daily-budget'
import { requireBotBudgetTimestamp } from '../../../shared/bots/bot-budget-calendar'
import { recordBotBudgetCheckpoint } from './bot-budget-checkpoint-ledger'
import { botBudgetTurnAdmission, type BotBudgetAdmission } from './bot-budget-turn-ownership'
import { priceBotBudgetTokens, validateBotBudgetTokens } from './bot-budget-event-pricing'
import { botBudgetObservationFingerprint } from './bot-budget-observation-fingerprint'

type Cumulative = Extract<BotBudgetUsageObservation, { mode: 'cumulative' }>

function cumulativeDelta(
  db: Database.Database,
  admission: BotBudgetAdmission,
  observation: Cumulative
): BotBudgetTokenCounts | null {
  const previous = db
    .prepare(
      'SELECT totals_json,observed_at,bot_id FROM bot_budget_sources WHERE provider=? AND source_id=?'
    )
    .get(observation.provider, observation.sourceId)
  if (
    previous &&
    (previous.bot_id !== admission.botId || Number(previous.observed_at) > observation.occurredAt)
  ) {
    return null
  }
  let delta: BotBudgetTokenCounts | null = observation.sourceStartsAtZero
    ? observation.tokens
    : null
  if (previous) {
    const totals: BotBudgetTokenCounts = JSON.parse(String(previous.totals_json))
    validateBotBudgetTokens(totals)
    delta = {
      input: observation.tokens.input - totals.input,
      cachedInput: observation.tokens.cachedInput - totals.cachedInput,
      cacheWrite: observation.tokens.cacheWrite - totals.cacheWrite,
      cacheWrite1h: observation.tokens.cacheWrite1h - totals.cacheWrite1h,
      output: observation.tokens.output - totals.output
    }
    if (Object.values(delta).some((value) => value < 0)) {
      return null
    }
  }
  db.prepare(`INSERT INTO bot_budget_sources(provider,source_id,totals_json,observed_at,bot_id,admission_id) VALUES(?,?,?,?,?,?)
    ON CONFLICT(provider,source_id) DO UPDATE SET totals_json=excluded.totals_json,observed_at=excluded.observed_at,admission_id=excluded.admission_id`).run(
    observation.provider,
    observation.sourceId,
    JSON.stringify(observation.tokens),
    observation.occurredAt,
    admission.botId,
    admission.id
  )
  return delta
}

export function recordBotBudgetCumulative(
  db: Database.Database,
  admission: BotBudgetAdmission,
  observation: Cumulative
): void {
  if (!db.isTransaction) {
    throw new Error('Usage accounting requires the journal writer transaction')
  }
  validateBotBudgetTokens(observation.tokens)
  if (observation.lastTokens) {
    validateBotBudgetTokens(observation.lastTokens)
  }
  const unavailable = () =>
    db.prepare('UPDATE bot_budget_admissions SET unavailable=1 WHERE id=?').run(admission.id)
  const eventId = JSON.stringify([observation.sourceId, observation.eventId])
  const fingerprint = botBudgetObservationFingerprint(observation)
  const previous = db
    .prepare(
      'SELECT admission_id,observation_json FROM bot_budget_events WHERE provider=? AND event_id=?'
    )
    .get(observation.provider, eventId)
  if (previous) {
    if (previous.admission_id !== admission.id || previous.observation_json !== fingerprint) {
      unavailable()
      if (previous.observation_json !== fingerprint) {
        db.prepare('UPDATE bot_budget_admissions SET unavailable=1 WHERE id=?').run(
          String(previous.admission_id)
        )
      }
    }
    return
  }
  const delta = cumulativeDelta(db, admission, observation)
  const exactRequest =
    delta &&
    observation.lastTokens &&
    delta.input === observation.lastTokens.input &&
    delta.cachedInput === observation.lastTokens.cachedInput &&
    delta.cacheWrite === observation.lastTokens.cacheWrite &&
    delta.cacheWrite1h === observation.lastTokens.cacheWrite1h &&
    delta.output === observation.lastTokens.output
  const cost = exactRequest
    ? priceBotBudgetTokens(observation.provider, observation.model, delta)
    : null
  if (cost === null) {
    unavailable()
  }
  db.prepare(`INSERT INTO bot_budget_events(provider,source_id,event_id,admission_id,bot_id,occurred_at,model,tokens_json,cost_microusd,observation_json)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    observation.provider,
    observation.sourceId,
    eventId,
    admission.id,
    admission.botId,
    observation.occurredAt,
    observation.model,
    JSON.stringify(delta ?? observation.tokens),
    cost,
    fingerprint
  )
  db.prepare('UPDATE bot_budget_admissions SET had_usage=1,metering_complete=? WHERE id=?').run(
    Number(observation.complete && cost !== null),
    admission.id
  )
}

export function recordBotBudgetMeterState(
  db: Database.Database,
  admission: BotBudgetAdmission,
  observation: Extract<BotBudgetUsageObservation, { mode: 'incomplete' | 'complete' }>
): void {
  if (!db.isTransaction) {
    throw new Error('Usage accounting requires the journal writer transaction')
  }
  const result = db
    .prepare(`INSERT OR IGNORE INTO bot_budget_events(provider,source_id,event_id,admission_id,bot_id,occurred_at,model,tokens_json,cost_microusd,observation_json)
    VALUES(?,?,?,?,?,?,?,?,0,?)`)
    .run(
      observation.provider,
      observation.sourceId,
      JSON.stringify([observation.mode, observation.sourceId, observation.eventId]),
      admission.id,
      admission.botId,
      observation.occurredAt,
      observation.model,
      '{}',
      botBudgetObservationFingerprint(observation)
    )
  if (result.changes > 0) {
    if (observation.mode === 'incomplete') {
      db.prepare('UPDATE bot_budget_admissions SET metering_complete=0 WHERE id=?').run(
        admission.id
      )
    } else {
      db.prepare(`UPDATE bot_budget_admissions SET metering_complete=1 WHERE id=? AND had_usage=1
        AND EXISTS(SELECT 1 FROM bot_budget_sources WHERE provider=? AND source_id=? AND bot_id=? AND admission_id=?)
        AND EXISTS(SELECT 1 FROM bot_budget_events usage WHERE usage.provider=? AND usage.source_id=? AND usage.admission_id=?
          AND usage.observation_json LIKE '["cumulative",%'
          AND usage.rowid=(SELECT MAX(latest.rowid) FROM bot_budget_events latest
            WHERE latest.provider=usage.provider AND latest.source_id=usage.source_id AND latest.admission_id=usage.admission_id
              AND latest.observation_json LIKE '["cumulative",%')
          AND (usage.cost_microusd IS NOT NULL OR usage.tokens_json=(SELECT totals_json FROM bot_budget_sources
            WHERE provider=usage.provider AND source_id=usage.source_id AND bot_id=usage.bot_id AND admission_id=usage.admission_id))
          AND usage.rowid>COALESCE((SELECT MAX(marker.rowid) FROM bot_budget_events marker
            WHERE marker.provider=usage.provider AND marker.source_id=usage.source_id AND marker.admission_id=usage.admission_id
                AND marker.observation_json LIKE '["incomplete",%'),0))`).run(
        admission.id,
        observation.provider,
        observation.sourceId,
        admission.botId,
        admission.id,
        observation.provider,
        observation.sourceId,
        admission.id
      )
    }
  }
}

export function recordBotBudgetUsage(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  observation: BotBudgetUsageObservation
): void {
  if (!db.isTransaction) {
    throw new Error('Usage accounting requires the journal writer transaction')
  }
  requireBotBudgetTimestamp(observation.occurredAt)
  if (
    !observation.sourceId ||
    !observation.eventId ||
    observation.sourceId.length > 512 ||
    observation.eventId.length > 2048
  ) {
    throw new Error('Invalid canonical usage identity')
  }
  const admission = botBudgetTurnAdmission(db, target, observation.turnItemId)
  if (!admission) {
    const owner = db
      .prepare(`SELECT bot_id,admission_id FROM bot_budget_checkpoints WHERE provider=? AND source_id=?
      UNION ALL SELECT bot_id,admission_id FROM bot_budget_sources WHERE provider=? AND source_id=? LIMIT 1`)
      .get(observation.provider, observation.sourceId, observation.provider, observation.sourceId)
    if (owner?.bot_id && owner.admission_id) {
      db.prepare(`INSERT OR IGNORE INTO bot_budget_events(provider,source_id,event_id,admission_id,bot_id,occurred_at,model,tokens_json,cost_microusd)
        VALUES(?,?,?,?,?,?,?,?,NULL)`).run(
        observation.provider,
        observation.sourceId,
        JSON.stringify(['unattributed', observation.sourceId, observation.eventId]),
        String(owner.admission_id),
        String(owner.bot_id),
        observation.occurredAt,
        observation.model,
        '{}'
      )
    }
    return
  }
  if (observation.mode === 'incomplete' || observation.mode === 'complete') {
    recordBotBudgetMeterState(db, admission, observation)
  } else if (observation.mode === 'checkpoint') {
    recordBotBudgetCheckpoint(db, admission, observation)
  } else {
    recordBotBudgetCumulative(db, admission, observation)
  }
}

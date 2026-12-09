import type Database from '../../sqlite/sync-database'
import type { BotBudgetUsageObservation } from '../../../shared/bots/bot-daily-budget'
import type { BotBudgetAdmission } from './bot-budget-turn-ownership'
import { botBudgetObservationFingerprint } from './bot-budget-observation-fingerprint'

type Checkpoint = Extract<BotBudgetUsageObservation, { mode: 'checkpoint' }>

export function recordBotBudgetCheckpoint(
  db: Database.Database,
  admission: BotBudgetAdmission,
  observation: Checkpoint
): void {
  const unavailable = () =>
    db.prepare('UPDATE bot_budget_admissions SET unavailable=1 WHERE id=?').run(admission.id)
  const key = JSON.stringify([observation.sourceId, observation.eventId])
  const fingerprint = botBudgetObservationFingerprint(observation)
  const duplicate = db
    .prepare(
      'SELECT admission_id,observation_json FROM bot_budget_events WHERE provider=? AND event_id=?'
    )
    .get(observation.provider, key)
  if (duplicate) {
    if (duplicate.admission_id !== admission.id || duplicate.observation_json !== fingerprint) {
      unavailable()
      if (duplicate.observation_json !== fingerprint) {
        db.prepare('UPDATE bot_budget_admissions SET unavailable=1 WHERE id=?').run(
          String(duplicate.admission_id)
        )
      }
    }
    return
  }
  const previous = db
    .prepare('SELECT * FROM bot_budget_checkpoints WHERE provider=? AND source_id=?')
    .get(observation.provider, observation.sourceId)
  const cost = observation.costMicrousd
  if (
    cost === null ||
    !Number.isSafeInteger(cost) ||
    cost < 0 ||
    (observation.resultIndex !== null &&
      (!Number.isSafeInteger(observation.resultIndex) || observation.resultIndex < 0))
  ) {
    unavailable()
    db.prepare(`INSERT INTO bot_budget_events(provider,source_id,event_id,admission_id,bot_id,occurred_at,model,tokens_json,cost_microusd,observation_json)
      VALUES(?,?,?,?,?,?,?,?,NULL,?)`).run(
      observation.provider,
      observation.sourceId,
      key,
      admission.id,
      admission.botId,
      observation.occurredAt,
      observation.model,
      '{}',
      fingerprint
    )
    return
  }
  const ordered = !previous || observation.occurredAt >= Number(previous.observed_at)
  const sameOwner = !previous || previous.bot_id === admission.botId
  const contiguous =
    !previous ||
    previous.result_index === null ||
    observation.resultIndex === null ||
    observation.resultIndex === Number(previous.result_index) + 1
  const delta = previous
    ? cost - Number(previous.cost_microusd)
    : observation.sourceStartsAtZero && observation.resultIndex === 0
      ? cost
      : null
  const verified = ordered && sameOwner && contiguous && delta !== null && delta >= 0
  if (!verified) {
    unavailable()
  }
  if (ordered && sameOwner && (!previous || cost >= Number(previous.cost_microusd))) {
    db.prepare(`INSERT INTO bot_budget_checkpoints(provider,source_id,bot_id,admission_id,cost_microusd,result_index,observed_at)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(provider,source_id) DO UPDATE SET admission_id=excluded.admission_id,
      cost_microusd=excluded.cost_microusd,result_index=excluded.result_index,observed_at=excluded.observed_at`).run(
      observation.provider,
      observation.sourceId,
      admission.botId,
      admission.id,
      cost,
      observation.resultIndex,
      observation.occurredAt
    )
  }
  db.prepare(`INSERT INTO bot_budget_events(provider,source_id,event_id,admission_id,bot_id,occurred_at,model,tokens_json,cost_microusd,observation_json)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    observation.provider,
    observation.sourceId,
    key,
    admission.id,
    admission.botId,
    observation.occurredAt,
    observation.model,
    '{}',
    verified ? delta : null,
    fingerprint
  )
  db.prepare('UPDATE bot_budget_admissions SET had_usage=1,metering_complete=? WHERE id=?').run(
    Number(
      observation.complete && ordered && sameOwner && contiguous && (delta === null || delta >= 0)
    ),
    admission.id
  )
}

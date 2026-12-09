import type Database from '../../sqlite/sync-database'
import type {
  BotBudgetUnavailable,
  BotDailyBudgetPolicy,
  BotDailyBudgetPolicyWrite,
  BotDailyBudgetStatus
} from '../../../shared/bots/bot-daily-budget'
import {
  botBudgetDay,
  requireBotBudgetAmount,
  requireBotBudgetTimestamp
} from '../../../shared/bots/bot-budget-calendar'

export function readBotBudgetPolicy(
  db: Database.Database,
  botId: string
): BotDailyBudgetPolicy | null {
  const row = db.prepare('SELECT * FROM bot_budget_policies WHERE bot_id=?').get(botId)
  return row
    ? {
        botId,
        enabled: Boolean(row.enabled),
        limitMicrousd: Number(row.limit_microusd),
        timezone: String(row.timezone),
        revision: Number(row.revision)
      }
    : null
}

export function writeBotBudgetPolicy(
  db: Database.Database,
  input: BotDailyBudgetPolicyWrite,
  now: number
): BotDailyBudgetStatus {
  if (!db.isTransaction) {
    throw new Error('Budget policy requires the journal writer transaction')
  }
  if (!input.botId || input.botId.length > 256 || typeof input.enabled !== 'boolean') {
    throw new Error('Invalid bot budget policy')
  }
  requireBotBudgetAmount(input.limitMicrousd)
  requireBotBudgetAmount(input.expectedRevision, true)
  botBudgetDay(now, input.timezone)
  const previous = readBotBudgetPolicy(db, input.botId)
  if ((previous?.revision ?? 0) !== input.expectedRevision) {
    throw new Error('Budget policy changed; reload before saving')
  }
  db.prepare(`INSERT INTO bot_budget_policies(bot_id,enabled,limit_microusd,timezone,revision) VALUES(?,?,?,?,?)
    ON CONFLICT(bot_id) DO UPDATE SET enabled=excluded.enabled,limit_microusd=excluded.limit_microusd,
      timezone=excluded.timezone,revision=excluded.revision`).run(
    input.botId,
    Number(input.enabled),
    input.limitMicrousd,
    input.timezone,
    input.expectedRevision + 1
  )
  return readBotBudgetStatus(db, input.botId, now)
}

function readBotBudgetWindow(db: Database.Database, policy: BotDailyBudgetPolicy, now: number) {
  const saved = db
    .prepare(`SELECT starts_at,ends_at FROM bot_budget_days
    WHERE bot_id=? AND timezone=? AND starts_at<=? AND ends_at>? ORDER BY starts_at DESC LIMIT 1`)
    .get(policy.botId, policy.timezone, now, now)
  if (saved) {
    const window = { start: Number(saved.starts_at), end: Number(saved.ends_at) }
    requireBotBudgetTimestamp(window.start)
    requireBotBudgetTimestamp(window.end)
    if (!(window.start <= now && now < window.end)) {
      throw new Error('Stored budget day is unavailable')
    }
    return window
  }
  const window = botBudgetDay(now, policy.timezone)
  if (db.isTransaction) {
    db.prepare(
      'INSERT INTO bot_budget_days(bot_id,timezone,starts_at,ends_at) VALUES(?,?,?,?)'
    ).run(policy.botId, policy.timezone, window.start, window.end)
  }
  return window
}

export function readBotBudgetStatus(
  db: Database.Database,
  botId: string,
  now: number,
  excludingAdmission?: string
): BotDailyBudgetStatus {
  requireBotBudgetTimestamp(now)
  const policy = readBotBudgetPolicy(db, botId)
  const coverage = db.prepare('SELECT started_at FROM bot_budget_coverage WHERE id=1').get()
  if (!coverage) {
    throw new Error('Budget coverage state is unavailable')
  }
  const coverageStartedAt = Number(coverage.started_at)
  const window = policy ? readBotBudgetWindow(db, policy, now) : null
  const costs = window
    ? db
        .prepare(`SELECT COALESCE(SUM(cost_microusd),0) AS cost,
    COALESCE(SUM(cost_microusd IS NULL),0) AS unpriced FROM bot_budget_events
    WHERE bot_id=? AND occurred_at>=? AND occurred_at<?`)
        .get(botId, window.start, window.end)
    : null
  const turns = window
    ? db
        .prepare(`SELECT COUNT(*) AS count FROM bot_budget_admissions
    WHERE bot_id=? AND admitted_at<? AND (completed_at IS NULL OR completed_at>?)
      AND (unavailable=1 OR (id<>? AND metering_complete=0))`)
        .get(botId, window.end, window.start, excludingAdmission ?? '')
    : null
  const usedMicrousd = Number(costs?.cost ?? 0)
  const unpricedEvents = Number(costs?.unpriced ?? 0)
  const gaps = window
    ? db
        .prepare(`SELECT COUNT(*) AS count FROM bot_budget_unavailable
    WHERE bot_id=? AND started_at<? AND (completed_at IS NULL OR completed_at>?)
          AND (completed_at IS NULL OR completed_at>started_at)`)
        .get(botId, window.end, window.start)
    : null
  const incompleteTurns = Number(turns?.count ?? 0) + Number(gaps?.count ?? 0)
  const unavailable =
    !Number.isSafeInteger(usedMicrousd) ||
    usedMicrousd < 0 ||
    !Number.isSafeInteger(coverageStartedAt) ||
    (window !== null && coverageStartedAt > window.start) ||
    unpricedEvents > 0 ||
    incompleteTurns > 0
  return {
    botId,
    policy,
    basis: 'estimated_api_equivalent_usd',
    usedMicrousd,
    unpricedEvents,
    incompleteTurns,
    coverageStartedAt,
    dayStartsAt: window?.start ?? null,
    resetsAt: window?.end ?? null,
    observedAt: now,
    reason: !policy?.enabled
      ? 'disabled'
      : unavailable
        ? 'accounting_unavailable'
        : usedMicrousd >= policy.limitMicrousd
          ? 'budget_exhausted'
          : 'available'
  }
}

export function recordBotBudgetUnavailable(
  db: Database.Database,
  input: BotBudgetUnavailable
): boolean {
  if (!db.isTransaction) {
    throw new Error('Budget coverage requires the journal writer transaction')
  }
  requireBotBudgetTimestamp(input.now)
  if (!input.botId || !input.sourceId || input.sourceId.length > 2048) {
    throw new Error('Invalid unavailable usage source')
  }
  const prefix = 'structured-session:'
  if (input.sourceId.startsWith(prefix)) {
    db.prepare(
      'INSERT OR IGNORE INTO bot_budget_session_owners(bot_id,session_id) VALUES(?,?)'
    ).run(input.botId, input.sourceId.slice(prefix.length))
  }
  const inserted =
    db
      .prepare(
        'INSERT OR IGNORE INTO bot_budget_unavailable(bot_id,source_id,started_at,completed_at) VALUES(?,?,?,?)'
      )
      .run(input.botId, input.sourceId, input.now, input.active ? null : input.now).changes > 0
  if (!inserted) {
    if (input.active) {
      db.prepare(
        'UPDATE bot_budget_unavailable SET completed_at=NULL WHERE bot_id=? AND source_id=?'
      ).run(input.botId, input.sourceId)
    } else {
      db.prepare(`UPDATE bot_budget_unavailable SET completed_at=CASE WHEN ? THEN started_at ELSE MAX(started_at,?) END
        WHERE bot_id=? AND source_id=? AND completed_at IS NULL`).run(
        Number(input.neverStarted === true),
        input.now,
        input.botId,
        input.sourceId
      )
    }
  }
  return inserted
}

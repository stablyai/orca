import type Database from '../../sqlite/sync-database'
import type { BotBudgetUnavailable } from '../../../shared/bots/bot-daily-budget'
import { requireBotBudgetTimestamp } from '../../../shared/bots/bot-budget-calendar'

export function rememberBotBudgetSourceEnd(
  db: Database.Database,
  input: Pick<BotBudgetUnavailable, 'sourceId' | 'incarnation' | 'now' | 'neverStarted'>
): void {
  requireBotBudgetTimestamp(input.now)
  if (!input.sourceId || input.sourceId.length > 2048 || (input.incarnation?.length ?? 0) > 256) {
    throw new Error('Invalid coverage source end')
  }
  db.prepare(`INSERT INTO bot_budget_source_ends(source_id,incarnation,observed_at,never_started) VALUES(?,?,?,?)
    ON CONFLICT(source_id,incarnation) DO UPDATE SET observed_at=MIN(observed_at,excluded.observed_at),
      never_started=MIN(never_started,excluded.never_started)`).run(
    input.sourceId,
    input.incarnation ?? '',
    input.now,
    Number(input.neverStarted === true)
  )
}

export function settleBotBudgetSourceGeneration(
  db: Database.Database,
  sessionId: string,
  fence: number,
  now: number,
  neverStarted = false
): void {
  const sourceId = `structured-session:${sessionId}`
  const incarnation = String(fence)
  rememberBotBudgetSourceEnd(db, {
    sourceId,
    incarnation,
    now,
    ...(neverStarted ? { neverStarted: true as const } : {})
  })
  for (const row of db
    .prepare(`SELECT bot_id FROM bot_budget_unavailable WHERE source_id=? AND incarnation=?
    UNION SELECT bot_id FROM bot_budget_unavailable_history WHERE source_id=? AND incarnation=?`)
    .all(sourceId, incarnation, sourceId, incarnation)) {
    recordBotBudgetCoverageObservation(db, {
      botId: String(row.bot_id),
      sourceId,
      incarnation,
      now,
      active: false,
      ...(neverStarted ? { neverStarted: true as const } : {})
    })
  }
}

export function recordBotBudgetCoverageObservation(
  db: Database.Database,
  input: BotBudgetUnavailable
): boolean {
  const incarnation = input.incarnation ?? ''
  if (incarnation.length > 256) {
    throw new Error('Invalid coverage incarnation')
  }
  const previous = db
    .prepare('SELECT * FROM bot_budget_unavailable WHERE bot_id=? AND source_id=?')
    .get(input.botId, input.sourceId)
  if (!input.active) {
    rememberBotBudgetSourceEnd(db, input)
  }
  const ended = db
    .prepare(
      `SELECT observed_at,never_started FROM bot_budget_source_ends WHERE source_id=? AND
        (incarnation=? OR (? >= 0 AND incarnation LIKE 'through:%' AND CAST(SUBSTR(incarnation,9) AS INTEGER)>=?))
        ORDER BY observed_at LIMIT 1`
    )
    .get(
      input.sourceId,
      incarnation,
      /^\d+$/.test(incarnation) ? Number(incarnation) : -1,
      /^\d+$/.test(incarnation) ? Number(incarnation) : -1
    )
  if (input.active && ended) {
    if (input.now > Number(ended.observed_at)) {
      return false
    }
    if (previous) {
      if (previous.incarnation !== incarnation) {
        db.prepare(`INSERT OR IGNORE INTO bot_budget_unavailable_history(bot_id,source_id,incarnation,started_at,completed_at)
          VALUES(?,?,?,?,?)`).run(
          input.botId,
          input.sourceId,
          incarnation,
          input.now,
          ended.never_started ? input.now : Number(ended.observed_at)
        )
      }
      return false
    }
  }
  if (!previous) {
    db.prepare(`INSERT INTO bot_budget_unavailable(bot_id,source_id,started_at,completed_at,incarnation,observed_at)
      VALUES(?,?,?,?,?,?)`).run(
      input.botId,
      input.sourceId,
      input.now,
      input.active
        ? ended
          ? ended.never_started
            ? input.now
            : Number(ended.observed_at)
          : null
        : input.now,
      incarnation,
      ended ? Number(ended.observed_at) : input.now
    )
    return true
  }
  if (!input.active && previous.incarnation !== incarnation) {
    db.prepare(`UPDATE bot_budget_unavailable_history SET completed_at=CASE WHEN ? THEN started_at
      ELSE MIN(COALESCE(completed_at,MAX(started_at,?)),MAX(started_at,?)) END
      WHERE bot_id=? AND source_id=? AND incarnation=?`).run(
      Number(input.neverStarted === true),
      input.now,
      input.now,
      input.botId,
      input.sourceId,
      incarnation
    )
    return false
  }
  if (!input.active && previous.completed_at !== null) {
    db.prepare(
      'UPDATE bot_budget_unavailable SET completed_at=CASE WHEN ? THEN started_at ELSE MIN(completed_at,MAX(started_at,?)) END WHERE bot_id=? AND source_id=?'
    ).run(Number(input.neverStarted === true), input.now, input.botId, input.sourceId)
    return false
  }
  if (
    input.active &&
    previous.incarnation === incarnation &&
    input.now < Number(previous.observed_at)
  ) {
    return false
  }
  if (previous.incarnation !== incarnation) {
    if (!input.active) {
      return false
    }
    if (
      db
        .prepare(
          'SELECT 1 FROM bot_budget_unavailable_history WHERE bot_id=? AND source_id=? AND incarnation=?'
        )
        .get(input.botId, input.sourceId, incarnation)
    ) {
      return false
    }
    db.prepare(`INSERT OR IGNORE INTO bot_budget_unavailable_history(bot_id,source_id,incarnation,started_at,completed_at)
      VALUES(?,?,?,?,?)`).run(
      input.botId,
      input.sourceId,
      String(previous.incarnation),
      Number(previous.started_at),
      previous.completed_at
    )
    db.prepare(`UPDATE bot_budget_unavailable SET incarnation=?,started_at=?,completed_at=?,observed_at=?
      WHERE bot_id=? AND source_id=?`).run(
      incarnation,
      input.now,
      input.active ? null : input.now,
      input.now,
      input.botId,
      input.sourceId
    )
    return true
  }
  if (previous.completed_at !== null) {
    return false
  }
  if (input.active) {
    db.prepare(
      'UPDATE bot_budget_unavailable SET observed_at=? WHERE bot_id=? AND source_id=?'
    ).run(input.now, input.botId, input.sourceId)
  } else {
    db.prepare(
      'UPDATE bot_budget_unavailable SET completed_at=?,observed_at=? WHERE bot_id=? AND source_id=?'
    ).run(
      input.neverStarted
        ? Number(previous.started_at)
        : Math.max(Number(previous.started_at), input.now),
      input.now,
      input.botId,
      input.sourceId
    )
  }
  return false
}

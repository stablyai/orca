import type Database from '../../sqlite/sync-database'

export type JournalSqlAcceptedInputs = {
  latestAcceptedTurnSequence: number
  latestPersonAcceptedSequence: number
}

/** Queued admissions read the provenance their attempt snapshotted, never a later edited card. */
export function readJournalSqlAcceptedInputs(
  db: Database.Database,
  prefix: readonly [string, string]
): JournalSqlAcceptedInputs {
  const latest = db
    .prepare(`SELECT accepted_sequence FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND dispatch_state='accepted' AND accepted_sequence IS NOT NULL
    ORDER BY accepted_sequence DESC LIMIT 1`)
    .get(...prefix)
  const person = db
    .prepare(`SELECT attempt.accepted_sequence FROM journal_submission_attempts AS attempt
    WHERE attempt.session_id=? AND attempt.epoch=? AND attempt.dispatch_state='accepted' AND attempt.accepted_sequence IS NOT NULL
      AND attempt.admitted_personal=1
    ORDER BY attempt.accepted_sequence DESC LIMIT 1`)
    .get(...prefix)
  return {
    latestAcceptedTurnSequence: Number(latest?.accepted_sequence ?? 0),
    latestPersonAcceptedSequence: Number(person?.accepted_sequence ?? 0)
  }
}

/** Newest accepted turn-opening personal-input submission times (`submitted_at`), newest first.
 *  Uses `journal_submission_person_acceptance` directly and excludes steered follow-ups so a steer
 *  into a running catch-up turn never shifts the cutoff. */
export function readJournalSqlRecentPersonalInputTimes(
  db: Database.Database,
  prefix: readonly [string, string],
  limit: number
): number[] {
  if (limit <= 0) {
    return []
  }
  const rows = db
    .prepare(`SELECT submitted_at FROM journal_submission_attempts
    INDEXED BY journal_submission_person_acceptance
    WHERE session_id=? AND epoch=? AND dispatch_state='accepted' AND accepted_sequence IS NOT NULL
      AND admitted_personal=1 AND current=1 AND steer_turn_item_id IS NULL
    ORDER BY accepted_sequence DESC LIMIT ?`)
    .all(...prefix, limit)
  return rows.map((row) => Number(row.submitted_at)).filter((at) => Number.isFinite(at) && at > 0)
}

export const JOURNAL_SQL_ACCEPTED_INPUT_COLUMNS = `
  (SELECT accepted_sequence FROM journal_submission_attempts
    WHERE session_id=head.session_id AND epoch=head.epoch AND dispatch_state='accepted'
      AND accepted_sequence IS NOT NULL ORDER BY accepted_sequence DESC LIMIT 1) AS latest_accepted,
  (SELECT accepted_sequence FROM journal_submission_attempts
    WHERE session_id=head.session_id AND epoch=head.epoch AND dispatch_state='accepted'
      AND accepted_sequence IS NOT NULL AND admitted_personal=1
    ORDER BY accepted_sequence DESC LIMIT 1) AS latest_person_accepted`

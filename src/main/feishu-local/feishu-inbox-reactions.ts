import type Database from '../sqlite/sync-database'
import { FEISHU_REACTION_CLEANUP_MAX_AGE_MS } from './feishu-resource-limits'

export function startFeishuInboxReaction(
  db: Database.Database,
  account: string,
  mid: string,
  now: number
): boolean {
  return Boolean(
    db
      .prepare(
        "UPDATE inbox SET progress=1,reaction_state='adding',reaction_at=? WHERE account=? AND mid=? AND progress=0 AND reaction_state='none'"
      )
      .run(now, account, mid).changes
  )
}

export function markFeishuInboxReactionAdded(
  db: Database.Database,
  account: string,
  mid: string,
  reactionId: string
): void {
  db.prepare(
    "UPDATE inbox SET reaction_id=?,reaction_state='added' WHERE account=? AND mid=? AND reaction_state='adding'"
  ).run(reactionId, account, mid)
}

export function markFeishuInboxReactionFailed(
  db: Database.Database,
  account: string,
  mid: string
): void {
  db.prepare(
    "UPDATE inbox SET reaction_state='failed' WHERE account=? AND mid=? AND reaction_state='adding'"
  ).run(account, mid)
}

export function readFeishuInboxReactionState(db: Database.Database, account: string, mid: string) {
  const row = db
    .prepare(
      'SELECT reaction_id AS id,reaction_state AS state,reaction_at AS at FROM inbox WHERE account=? AND mid=?'
    )
    .get(account, mid)
  return (
    row && {
      id: typeof row.id === 'string' ? row.id : null,
      state: String(row.state),
      at: typeof row.at === 'number' ? row.at : 0
    }
  )
}

export function readFeishuInboxReactionCandidates(
  db: Database.Database,
  account: string,
  cutoff: number,
  limit: number,
  after?: string
): { mid: string; id: string | null }[] {
  return db
    .prepare(
      "SELECT mid,reaction_id AS id FROM inbox WHERE account=? AND reaction_state IN ('adding','added') AND (reply_done=1 OR (reaction_at>0 AND reaction_at<=?)) AND (? IS NULL OR mid>?) ORDER BY mid LIMIT ?"
    )
    .all(account, cutoff, after ?? null, after ?? null, limit)
    .map((row) => ({
      mid: String(row.mid),
      id: typeof row.id === 'string' ? row.id : null
    }))
}

export function markFeishuInboxReactionRemoved(
  db: Database.Database,
  account: string,
  mid: string
): void {
  db.prepare(
    "UPDATE inbox SET reaction_id=NULL,reaction_state='removed' WHERE account=? AND mid=?"
  ).run(account, mid)
}

/** A reaction that cannot be removed before the deadline must not pin inbox retention forever. */
export function markFeishuInboxReactionCleanupFailed(
  db: Database.Database,
  account: string,
  mid: string,
  now: number
): void {
  db.prepare(
    "UPDATE inbox SET reaction_state=CASE WHEN reaction_at<=? THEN 'orphaned' ELSE reaction_state END WHERE account=? AND mid=? AND reaction_state IN ('adding','added')"
  ).run(now - FEISHU_REACTION_CLEANUP_MAX_AGE_MS, account, mid)
}

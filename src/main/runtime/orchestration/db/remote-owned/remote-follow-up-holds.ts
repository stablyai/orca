import { randomUUID } from 'node:crypto'
import type { OrchestrationDb } from '../orchestration-db'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'

export type RemoteFollowUpHoldRow = {
  hold_id: string
  conversation_id: string
  run_id: string
  environment_id: string
  target_dispatch_id: string
  bot_id: string
  request_key: string | null
  state: 'reserved' | 'confirmed'
  resolved_dispatch_id: string | null
  created_at: string
  updated_at: string
}

export type ReserveRemoteFollowUpHoldResult =
  | { kind: 'reserved'; hold: RemoteFollowUpHoldRow }
  | { kind: 'reused'; hold: RemoteFollowUpHoldRow }
  | { kind: 'replay'; hold: RemoteFollowUpHoldRow }

const inFlightHoldIds = new Set<string>()

export function markRemoteFollowUpHoldInFlight(holdId: string): void {
  inFlightHoldIds.add(holdId)
}

export function unmarkRemoteFollowUpHoldInFlight(holdId: string): void {
  inFlightHoldIds.delete(holdId)
}

export function getRemoteFollowUpHoldByRequest(
  db: OrchestrationDb,
  conversationId: string,
  requestKey: string
): RemoteFollowUpHoldRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over remote_follow_up_holds matches RemoteFollowUpHoldRow.
  return db.db
    .prepare(
      `SELECT * FROM remote_follow_up_holds
       WHERE conversation_id = ? AND request_key = ?`
    )
    .get(conversationId, requestKey) as RemoteFollowUpHoldRow | undefined
}

/**
 * Atomically checks for an existing hold/tombstone for `requestKey`, or enforces Bot capacity and
 * inserts a durable `'reserved'` hold so lost-answer follow-ups survive timeouts and restarts.
 */
export function reserveRemoteFollowUpHold(
  db: OrchestrationDb,
  params: {
    conversationId: string
    runId: string
    environmentId: string
    targetDispatchId: string
    botId: string
    requestKey: string | null
    assertCapacity: () => void
  }
): ReserveRemoteFollowUpHoldResult {
  return runLifecycleWriteTransaction(db.db, 'reserve_remote_follow_up_hold', () => {
    if (params.requestKey !== null) {
      const existing = getRemoteFollowUpHoldByRequest(db, params.conversationId, params.requestKey)
      if (existing) {
        return existing.state === 'confirmed'
          ? { kind: 'replay', hold: existing }
          : { kind: 'reused', hold: existing }
      }
    }
    params.assertCapacity()
    const holdId = `rfuh_${randomUUID()}`
    db.db
      .prepare(
        `INSERT INTO remote_follow_up_holds (
           hold_id, conversation_id, run_id, environment_id,
           target_dispatch_id, bot_id, request_key, state
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'reserved')`
      )
      .run(
        holdId,
        params.conversationId,
        params.runId,
        params.environmentId,
        params.targetDispatchId,
        params.botId,
        params.requestKey
      )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: row was just inserted by hold_id.
    const inserted = db.db
      .prepare('SELECT * FROM remote_follow_up_holds WHERE hold_id = ?')
      .get(holdId) as RemoteFollowUpHoldRow
    return { kind: 'reserved', hold: inserted }
  })
}

export function confirmRemoteFollowUpHold(
  db: OrchestrationDb,
  holdId: string,
  options: { resolvedDispatchId?: string | null; keepTombstone: boolean }
): void {
  if (options.keepTombstone) {
    db.db
      .prepare(
        `UPDATE remote_follow_up_holds
         SET state = 'confirmed',
             resolved_dispatch_id = COALESCE(?, resolved_dispatch_id),
             updated_at = datetime('now')
         WHERE hold_id = ?`
      )
      .run(options.resolvedDispatchId ?? null, holdId)
    return
  }
  db.db.prepare('DELETE FROM remote_follow_up_holds WHERE hold_id = ?').run(holdId)
}

export function deleteReservedRemoteFollowUpHold(db: OrchestrationDb, holdId: string): void {
  db.db
    .prepare(`DELETE FROM remote_follow_up_holds WHERE hold_id = ? AND state = 'reserved'`)
    .run(holdId)
}

/**
 * When a newly-imported remote follow-up Dispatch arrives for a target Dispatch, convert the oldest
 * pending hold for that target into `'confirmed'` (keeping caller-keyed tombstones for replay) so
 * the follow-up is not double-counted once `remote_dispatches` owns the slot.
 */
export function resolveReservedFollowUpHoldOnImport(
  db: OrchestrationDb,
  params: { conversationId: string; targetDispatchId: string; resolvedDispatchId: string }
): void {
  const alreadyLinked = db.db
    .prepare(
      `SELECT 1 FROM remote_follow_up_holds
       WHERE conversation_id = ? AND resolved_dispatch_id = ? LIMIT 1`
    )
    .get(params.conversationId, params.resolvedDispatchId)
  if (alreadyLinked !== undefined) {
    return
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over remote_follow_up_holds matches RemoteFollowUpHoldRow.
  const pending = db.db
    .prepare(
      `SELECT * FROM remote_follow_up_holds
       WHERE conversation_id = ? AND target_dispatch_id = ? AND state = 'reserved'
       ORDER BY created_at ASC, rowid ASC
       LIMIT 1`
    )
    .get(params.conversationId, params.targetDispatchId) as RemoteFollowUpHoldRow | undefined
  if (!pending) {
    return
  }
  confirmRemoteFollowUpHold(db, pending.hold_id, {
    resolvedDispatchId: params.resolvedDispatchId,
    keepTombstone: pending.request_key !== null
  })
}

export function listReconcilableRemoteFollowUpHolds(
  db: OrchestrationDb,
  botId: string
): RemoteFollowUpHoldRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: h.* matches RemoteFollowUpHoldRow.
  const rows = db.db
    .prepare(
      `SELECT h.* FROM remote_follow_up_holds h
       JOIN remote_run_links l ON l.conversation_id = h.conversation_id AND l.state = 'open'
       WHERE h.bot_id = ? AND h.state = 'reserved'
       ORDER BY h.created_at ASC, h.rowid ASC`
    )
    .all(botId) as RemoteFollowUpHoldRow[]
  return rows.filter((row) => !inFlightHoldIds.has(row.hold_id))
}

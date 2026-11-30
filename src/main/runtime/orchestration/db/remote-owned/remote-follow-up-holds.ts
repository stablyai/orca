import { randomUUID } from 'node:crypto'
import type { OrchestrationDb } from '../orchestration-db'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import type { LegacyBotDispatchCandidate } from '../worker-dispatch/bot-worker-concurrency'
import { getRemoteDispatch, isRemoteDispatchActive } from './remote-dispatch-records'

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
  attempt_generation: number
  created_at: string
  updated_at: string
}

export type ReserveRemoteFollowUpHoldResult =
  | { kind: 'reserved'; hold: RemoteFollowUpHoldRow; reusesRetainedSlot: boolean }
  | { kind: 'reused'; hold: RemoteFollowUpHoldRow; reusesRetainedSlot: boolean }
  | { kind: 'replay'; hold: RemoteFollowUpHoldRow; reusesRetainedSlot: false }

type InFlightHoldTracker = {
  activeAttempts: number
  hasAmbiguousAttempt: boolean
}

const inFlightHolds = new Map<string, InFlightHoldTracker>()

export function beginRemoteFollowUpHoldAttempt(holdId: string): void {
  const existing = inFlightHolds.get(holdId)
  if (existing) {
    existing.activeAttempts += 1
    return
  }
  inFlightHolds.set(holdId, { activeAttempts: 1, hasAmbiguousAttempt: false })
}

export function finishRemoteFollowUpHoldAttempt(
  db: OrchestrationDb,
  holdId: string,
  outcome: 'confirmed' | 'definite_no_effect' | 'ambiguous'
): void {
  if (outcome === 'confirmed') {
    inFlightHolds.delete(holdId)
    return
  }
  const tracker = inFlightHolds.get(holdId)
  if (!tracker) {
    if (outcome === 'definite_no_effect') {
      deleteReservedRemoteFollowUpHold(db, holdId)
    }
    return
  }
  if (outcome === 'ambiguous') {
    tracker.hasAmbiguousAttempt = true
  }
  tracker.activeAttempts = Math.max(0, tracker.activeAttempts - 1)
  if (tracker.activeAttempts === 0) {
    const canDelete = outcome === 'definite_no_effect' && !tracker.hasAmbiguousAttempt
    inFlightHolds.delete(holdId)
    if (canDelete) {
      deleteReservedRemoteFollowUpHold(db, holdId)
    }
  }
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

function isRetainedRemoteDispatchForBot(
  db: OrchestrationDb,
  params: {
    conversationId: string
    targetDispatchId: string
    botId: string
    resolveLegacyBotId?: (candidate: LegacyBotDispatchCandidate) => string | null
  }
): { matched: boolean; legacyUntagged: boolean } {
  const record = getRemoteDispatch(db, params.targetDispatchId)
  if (
    !record ||
    record.conversation_id !== params.conversationId ||
    record.task_settled_here === 2 ||
    isRemoteDispatchActive(record) ||
    record.terminal_retained !== 1
  ) {
    return { matched: false, legacyUntagged: false }
  }
  if (record.bot_id === params.botId) {
    return { matched: true, legacyUntagged: false }
  }
  if (
    record.bot_id === null &&
    params.resolveLegacyBotId?.({
      runId: record.run_id,
      creatorOrcaSessionId: record.creator_orca_session_id
    }) === params.botId
  ) {
    return { matched: true, legacyUntagged: true }
  }
  return { matched: false, legacyUntagged: false }
}

function isTransferableRetainedRemoteDispatch(
  db: OrchestrationDb,
  params: {
    conversationId: string
    targetDispatchId: string
    botId: string
    resolveLegacyBotId?: (candidate: LegacyBotDispatchCandidate) => string | null
  }
): { transferable: boolean; legacyUntagged: boolean } {
  const retained = isRetainedRemoteDispatchForBot(db, params)
  if (!retained.matched) {
    return { transferable: false, legacyUntagged: false }
  }
  const existingHold = db.db
    .prepare(
      `SELECT 1 FROM remote_follow_up_holds
       WHERE conversation_id = ? AND target_dispatch_id = ? AND state = 'reserved'
       LIMIT 1`
    )
    .get(params.conversationId, params.targetDispatchId)
  return { transferable: existingHold === undefined, legacyUntagged: retained.legacyUntagged }
}

/**
 * Atomically checks for an existing hold/tombstone for `requestKey`, or enforces Bot capacity and
 * inserts a durable `'reserved'` hold so lost-answer follow-ups survive timeouts and restarts.
 * When targeting a settled kept-open remote worker (`terminal_retained = 1`) for the same Bot with
 * no other reserved follow-up hold in flight, verifies and accounts for transferring that slot
 * instead of demanding an extra slot.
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
    resolveLegacyBotId?: (candidate: LegacyBotDispatchCandidate) => string | null
    assertCapacity: (options: { excludeRemoteDispatchId?: string }) => void
  }
): ReserveRemoteFollowUpHoldResult {
  return runLifecycleWriteTransaction(db.db, 'reserve_remote_follow_up_hold', () => {
    if (params.requestKey !== null) {
      const existing = getRemoteFollowUpHoldByRequest(db, params.conversationId, params.requestKey)
      if (existing) {
        if (existing.state === 'confirmed') {
          return { kind: 'replay', hold: existing, reusesRetainedSlot: false }
        }
        // Bump attempt_generation so any concurrent reconciliation probe that observed the prior
        // generation cannot delete this hold after a same-key retry reuses it.
        db.db
          .prepare(
            `UPDATE remote_follow_up_holds
             SET attempt_generation = attempt_generation + 1, updated_at = datetime('now')
             WHERE hold_id = ? AND state = 'reserved'`
          )
          .run(existing.hold_id)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: row exists by hold_id.
        const refreshed = db.db
          .prepare('SELECT * FROM remote_follow_up_holds WHERE hold_id = ?')
          .get(existing.hold_id) as RemoteFollowUpHoldRow
        const retained = isRetainedRemoteDispatchForBot(db, {
          conversationId: params.conversationId,
          targetDispatchId: params.targetDispatchId,
          botId: params.botId,
          resolveLegacyBotId: params.resolveLegacyBotId
        })
        return { kind: 'reused', hold: refreshed, reusesRetainedSlot: retained.matched }
      }
    }
    const transfer = isTransferableRetainedRemoteDispatch(db, {
      conversationId: params.conversationId,
      targetDispatchId: params.targetDispatchId,
      botId: params.botId,
      resolveLegacyBotId: params.resolveLegacyBotId
    })
    const reusesRetainedSlot = transfer.transferable
    if (reusesRetainedSlot && transfer.legacyUntagged) {
      // Back-tag the verified legacy retained remote dispatch inside the transaction so the SQL
      // retained-slot transfer predicate (`h.bot_id = rd.bot_id`) avoids double-counting it while
      // the reserved hold is active; rolled back automatically if assertCapacity rejects.
      db.db
        .prepare('UPDATE remote_dispatches SET bot_id = ? WHERE dispatch_id = ? AND bot_id IS NULL')
        .run(params.botId, params.targetDispatchId)
    }
    params.assertCapacity({
      excludeRemoteDispatchId: reusesRetainedSlot ? params.targetDispatchId : undefined
    })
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
    return { kind: 'reserved', hold: inserted, reusesRetainedSlot }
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

export function deleteReservedRemoteFollowUpHoldIfUnchanged(
  db: OrchestrationDb,
  holdId: string,
  expectedGeneration: number
): boolean {
  if (inFlightHolds.has(holdId)) {
    return false
  }
  const result = db.db
    .prepare(
      `DELETE FROM remote_follow_up_holds
       WHERE hold_id = ? AND state = 'reserved' AND attempt_generation = ?`
    )
    .run(holdId, expectedGeneration)
  return Number(result.changes) > 0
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
  return rows.filter((row) => !inFlightHolds.has(row.hold_id))
}

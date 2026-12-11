import { ORCHESTRATION_LEGACY_RUN_ID as LEGACY_RUN_ID } from '../../../../../shared/orchestration/orchestration-rpc-contract'
import type { OrchestrationDb } from '../orchestration-db'
import { notifyPeerMailQueued } from '../../federation/peer-mail/peer-mail-waiters'
import type { ResetRemovedWork } from '../../../../../shared/orchestration/orchestration-removed-work'
import {
  readRemovedWorkWatermark,
  summarizeRemovedWorkSince
} from './removed-orchestration-work-read'
import { OWE_REMOTE_RUN_CANCELS_SQL } from '../remote-owned/remote-run-links'

/** Returns the removed-work watermark, read inside the transaction so the reply counts only this reset. */
export function runResetTransaction(
  this: OrchestrationDb,
  statements: string,
  { removesDispatches = false }: { removesDispatches?: boolean } = {}
): number {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    // Why unguarded: an error that ends the transaction must roll the whole reset back, not let the deletes autocommit.
    const watermark = readRemovedWorkWatermark(this.db)
    if (removesDispatches) {
      // Their paired coordinator learns of it from its queue, which the reset keeps.
      this.queueRemovedPeerRunDispatches('reset on the server running it')
    }
    const creators =
      removesDispatches && this.sessionWorkersListener
        ? this.db
            .prepare(
              'SELECT DISTINCT creator_orca_session_id AS id FROM dispatch_contexts WHERE creator_orca_session_id IS NOT NULL'
            )
            .all()
        : []
    this.db.exec(statements)
    this.db.exec('COMMIT')
    if (creators.length) {
      queueMicrotask(() => {
        for (const row of creators) {
          if (
            typeof row === 'object' &&
            row !== null &&
            'id' in row &&
            typeof row.id === 'string'
          ) {
            this.sessionWorkersListener?.(row.id)
          }
        }
      })
    }
    notifyPeerMailQueued(this.db)
    return watermark
  } catch (error) {
    try {
      this.db.exec('ROLLBACK')
    } catch {
      // A failed commit may already roll back; preserve the original error if rollback also fails.
    }
    throw error
  }
}

export function resetAll(this: OrchestrationDb): void {
  // Keep receipts so a lost reset reply cannot replay the mutation.
  this.runResetTransaction(
    `
    ${OWE_REMOTE_RUN_CANCELS_SQL}
    DELETE FROM coordinator_runs;
    DELETE FROM worker_dock_delegations;
    DELETE FROM decision_gates;
    DELETE FROM remote_questions;
    DELETE FROM question_threads;
    DELETE FROM deliveries;
    DELETE FROM legacy_mail_receipts;
    DELETE FROM legacy_operation_receipts;
    DELETE FROM legacy_compatibility_principals;
    DELETE FROM legacy_adoptions;
    DELETE FROM federation_relay_items WHERE NOT (direction = 'to_home' AND dispatch_id IN (SELECT conversation_id FROM peer_runs));
    DELETE FROM remote_dispatch_attachments;
    DELETE FROM federated_dispatches;
    DELETE FROM worker_terminal_archives;
    DELETE FROM worker_terminal_resources;
    DELETE FROM attempt_observation_facts;
    DELETE FROM structured_pointer_operations;
    DELETE FROM worker_dispatches;
    DELETE FROM worker_presence;
    DELETE FROM dispatch_contexts;
    DELETE FROM tasks;
    DELETE FROM messages;
    DELETE FROM message_dispatch_provenance;
    DELETE FROM run_coordinator_handles;
    DELETE FROM runs;
    DELETE FROM removed_orchestration_work;
    INSERT INTO runs (id, objective, home_database, consumer_generation, legacy)
      VALUES ('${LEGACY_RUN_ID}', 'Legacy orchestration state (inspect only)', 'this_database', 0, 1);
  `,
    { removesDispatches: true }
  )
  this.hasAnyDispatchContextsCache = undefined
}

export function resetTasks(this: OrchestrationDb): ResetRemovedWork | undefined {
  // Messages survive, and so do replies waiting for a paired Orca to pull them; close threads so orphaned questions cannot masquerade as generic replies.
  const watermark = this.runResetTransaction(
    `
    ${OWE_REMOTE_RUN_CANCELS_SQL}
    DELETE FROM coordinator_runs;
    DELETE FROM decision_gates;
    DELETE FROM remote_questions;
    UPDATE question_threads
      SET status = 'closed', closed_at = COALESCE(closed_at, datetime('now')), awaiting = NULL
      WHERE status = 'pending';
    DELETE FROM legacy_mail_receipts;
    DELETE FROM legacy_operation_receipts;
    DELETE FROM legacy_compatibility_principals;
    DELETE FROM legacy_adoptions;
    DELETE FROM federation_relay_items WHERE kind <> 'peer_mail' AND NOT (direction = 'to_home' AND dispatch_id IN (SELECT conversation_id FROM peer_runs));
    DELETE FROM remote_dispatch_attachments;
    DELETE FROM federated_dispatches;
    DELETE FROM worker_terminal_archives;
    DELETE FROM worker_terminal_resources;
    DELETE FROM attempt_observation_facts;
    DELETE FROM structured_pointer_operations;
    DELETE FROM worker_dispatches;
    DELETE FROM worker_presence;
    DELETE FROM dispatch_contexts;
    DELETE FROM tasks;
  `,
    { removesDispatches: true }
  )
  this.hasAnyDispatchContextsCache = undefined
  return summarizeRemovedWorkSince(this.db, watermark)
}

export function resetMessages(this: OrchestrationDb): void {
  // Keep relay rows for contiguous cross-server cursors; drop pointer operations whose deleted message batch no longer exists.
  this.runResetTransaction(`
    DELETE FROM legacy_mail_receipts;
    DELETE FROM question_threads;
    DELETE FROM deliveries;
    DELETE FROM messages;
    DELETE FROM message_dispatch_provenance;
    DELETE FROM structured_pointer_operations;
    DELETE FROM worker_dock_delegations;
  `)
}

export type OrchestrationResetMethods = {
  runResetTransaction: typeof runResetTransaction
  resetAll: typeof resetAll
  resetTasks: typeof resetTasks
  resetMessages: typeof resetMessages
}

export function attachOrchestrationReset(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    runResetTransaction,
    resetAll,
    resetTasks,
    resetMessages
  })
}

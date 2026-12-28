import { OrchestrationStore } from '../orchestration-store'
import { ORCHESTRATION_LEGACY_RUN_ID as LEGACY_RUN_ID } from '../../../../../shared/orchestration/orchestration-rpc-contract'
import { clearWorkerMailCutoffs } from '../messages/worker-mail-cutoff'
import { notifyPeerMailQueued } from '../../federation/peer-mail/peer-mail-waiters'
import type { ResetRemovedWork } from '../../../../../shared/orchestration/orchestration-removed-work'
import {
  readRemovedWorkWatermark,
  summarizeRemovedWorkSince
} from './removed-orchestration-work-read'
import { OWE_REMOTE_RUN_CANCELS_SQL } from '../remote-owned/remote-run-links'

// The owner's answers go with the mail: one its agent never read reopens its question for the owner.
const REOPEN_UNREAD_ANSWERS_SQL = `
    UPDATE owner_messages
      SET state = 'open', answer_text = NULL, closed_at = NULL, closed_by = NULL,
          updated_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
      WHERE state = 'answered' AND answer_mail_id IS NOT NULL AND answer_read_at IS NULL;
    UPDATE owner_messages SET answer_mail_id = NULL WHERE answer_mail_id IS NOT NULL;`

export class OrchestrationResetStore extends OrchestrationStore {
  /** Returns the removed-work watermark, read inside the transaction so the reply counts only this reset. */
  runResetTransaction(
    statements: string,
    { removesDispatches = false }: { removesDispatches?: boolean } = {}
  ): number {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // Why unguarded: an error that ends the transaction must roll the whole reset back, not let the deletes autocommit.
      const watermark = readRemovedWorkWatermark(this.db)
      if (removesDispatches) {
        // Their paired coordinator learns of it from its queue, which the reset keeps.
        this.orchestration.peerRuns.queueRemovedPeerRunDispatches('reset on the server running it')
      }
      this.db.exec(statements)
      this.db.exec('COMMIT')
      if (removesDispatches) {
        clearWorkerMailCutoffs(this.db)
        this.orchestration.workerStatusListener?.(null, 'deleted')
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

  resetAll(): void {
    return this.notifyCrewAfter('resetAll', undefined, () => {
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
    ${REOPEN_UNREAD_ANSWERS_SQL}
    DELETE FROM messages;
    DELETE FROM message_dispatch_provenance;
    DELETE FROM redirected_mail_takes;
    DELETE FROM run_coordinator_handles;
    DELETE FROM runs;
    DELETE FROM removed_orchestration_work;
    INSERT INTO runs (id, objective, home_database, consumer_generation, legacy)
      VALUES ('${LEGACY_RUN_ID}', 'Legacy orchestration state (inspect only)', 'this_database', 0, 1);
  `,
        { removesDispatches: true }
      )
      this.orchestration.hasAnyDispatchContextsCache = undefined
      this.orchestration.ownerQuestionsReopenedListener?.()
    })
  }

  resetTasks(): ResetRemovedWork | undefined {
    return this.notifyCrewAfter('resetTasks', undefined, () => {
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
    DELETE FROM redirected_mail_takes;
    DELETE FROM dispatch_contexts;
    DELETE FROM tasks;
  `,
        { removesDispatches: true }
      )
      this.orchestration.hasAnyDispatchContextsCache = undefined
      return summarizeRemovedWorkSince(this.db, watermark)
    })
  }

  resetMessages(): void {
    return this.notifyCrewAfter('resetMessages', undefined, () => {
      // Keep relay rows for contiguous cross-server cursors; drop pointer operations whose deleted message batch no longer exists.
      this.runResetTransaction(`
    DELETE FROM legacy_mail_receipts;
    DELETE FROM question_threads;
    DELETE FROM deliveries;
    ${REOPEN_UNREAD_ANSWERS_SQL}
    DELETE FROM messages;
    DELETE FROM message_dispatch_provenance;
    DELETE FROM redirected_mail_takes;
    DELETE FROM structured_pointer_operations;
    DELETE FROM worker_dock_delegations;
  `)
      this.orchestration.ownerQuestionsReopenedListener?.()
    })
  }
}

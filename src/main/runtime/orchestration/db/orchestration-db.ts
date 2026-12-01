import { CrewChanges } from '../crew/crew-changes'
import Database from '../../../sqlite/sync-database'
import { SqliteIdleShrinkTimer } from '../../../sqlite/row-cache/sqlite-idle-shrink-timer'
import { attachOrchestrationDbMethods } from './attach-orchestration-db-methods'
import type { MailHandBack } from './messages/helper-mailbox-hand-back'
import { hardenOrchestrationDatabaseFiles } from './database-file-permissions'
import { backfillFederatedStubHomeRuns } from './federation/federated-stub-home-run-backfill'
import type { OrchestrationDbMethods } from './orchestration-db-methods'
import {
  installRemovedWorkCapture,
  isRemovedWorkCaptureIntact
} from './reset/removed-orchestration-work-store'
import {
  createCoordinatorMailRoutingTrigger,
  createRunCoordinatorAddressTriggers,
  rememberCurrentRunCoordinatorHandles
} from './runs/run-coordinator-mail-routing'
import { createTables } from './schema/create-tables'
import { createPeerRunQueueTriggers } from './peer-runs/peer-run-queue-sql'
import { migrate } from './schema/migrate'
import { backfillStructuredWorkerOrcaSessionIds } from './schema/structured-worker-orca-session-backfill'
import { reconcileSettledWorkerDispatches } from './worker-dispatch/worker-dispatch-settlement'
import { installWorkerStatusNotice, type DispatchRowChange } from './worker-status-notice'
import { refreshOutstandingDeliveryTrigger } from './schema/migrate-v41'
import { revokeAgentSessionPublicationFences } from '../../agent-session/agent-session-publication-fence'
import { RUN_PANE_KEY_MATCH_SUFFIX_SQL } from './pane-key-match'
import { installWorkerTerminalPriorOwnerIndex } from './worker-terminal/worker-terminal-prior-owner-index'
import { installWorkerTerminalReleaseAttempts } from './worker-terminal/worker-terminal-release-attempt'
import { STARTING_WORKER_TERMINAL_INDEX_SQL } from './worker-dispatch/worker-terminal-claim'
import { WORKER_DISPATCH_WORKTREE_INDEX_SQL } from './worker-dispatch/worker-created-worktrees'
import { UNRELEASED_MINTED_WORKER_TERMINAL_SQL } from './worker-terminal/worker-terminal-still-owned-listing'
import { installWorkerDockSchema } from './schema/worker-dock-schema'
import { WorkerDockSourcePresence } from './worker-dock-source-presence'
import {
  OrchestrationDbChangeBus,
  type DispatchWriteCollector,
  type OrchestrationDbChangeListener
} from './orchestration-db-change-events'

class OrchestrationDbCore {
  readonly crewChanges = new CrewChanges()
  db: Database.Database
  // Keep the 32 MiB page cache warm across active read-heavy periods; shrink after 5m of write idleness.
  private readonly idleShrink = new SqliteIdleShrinkTimer(5 * 60_000)
  private readonly getShrinkableDb = (): Database.Database | null => (this.closed ? null : this.db)
  readonly workerDockSources: WorkerDockSourcePresence

  // Cache Dispatch emptiness to skip per-terminal queries on 16ms graph ticks for users without orchestration.
  hasAnyDispatchContextsCache: boolean | undefined
  localMutationCallerFingerprint: string | undefined
  /** Legacy test-only hook; production code subscribes via `onChangeEvents`. */
  workerStatusListener: ((dispatchId: string | null, change: DispatchRowChange) => void) | undefined
  private readonly changeBus: OrchestrationDbChangeBus
  private mailReadWantedFlag = true
  private closed = false
  private readonly closeListeners = new Set<() => void>()
  private workerStatusNoticeSuppressedDepth = 0
  /** The user's auto-close switch; this runtime's choice also governs the remote workers it coordinates. */
  workerAutoReleaseEnabled: (() => boolean) | undefined
  /** PTYs whose pointers were released this session; title edges skip the release write for them. */
  readonly releasedPointerPtyIds = new Set<string>()

  constructor(dbPath: (string & {}) | ':memory:') {
    this.db = new Database(dbPath)
    // First, so opening beside another connection's checkpoint waits rather than failing.
    // auto_vacuum before WAL and any table so a new file returns free pages in bounded steps.
    // Truncate WAL back to 8 MiB after checkpoint; temp_store=MEMORY avoids temp-dir failures (#38123).
    // Keep hot B-tree pages resident (32 MiB); avoid mmap_size which conflicts with Windows quit-time
    // file truncation (ERROR_USER_MAPPED_FILE) and POSIX external-connection truncation (SIGBUS).
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA auto_vacuum = INCREMENTAL;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA journal_size_limit = 8388608;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -32768;
    `)
    createTables.call(this as unknown as OrchestrationDb)
    // Read before migrate, which drops the capture triggers it may need to rebuild around.
    const removedWorkCaptureWasIntact = isRemovedWorkCaptureIntact(this.db)
    migrate.call(this as unknown as OrchestrationDb)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attached schema methods are installed before any DB instance is constructed.
    installWorkerDockSchema.call(this as unknown as OrchestrationDb)
    this.workerDockSources = new WorkerDockSourcePresence(this.db)
    refreshOutstandingDeliveryTrigger(this.db)
    installWorkerTerminalPriorOwnerIndex(this)
    installWorkerTerminalReleaseAttempts(this)
    for (const [table, columns] of [
      // reply_to: the message a reply answers, when its sender named one.
      ['messages', ['answer_sender_snapshot', 'reply_to', 'whole_offer_operation_id']],
      ['federation_relay_items', ['answer_sender_report']],
      ['message_dispatch_provenance', ['sender_snapshot']]
    ] as const) {
      const existing = new Set(
        this.db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((row) => row.name)
      )
      for (const column of columns) {
        if (!existing.has(column)) {
          this.db.exec(
            table === 'messages' && column === 'whole_offer_operation_id'
              ? `BEGIN IMMEDIATE;
                 ALTER TABLE ${table} ADD COLUMN ${column} TEXT;
                 UPDATE messages SET whole_offer_operation_id =
                   (SELECT s.operation_id FROM structured_mail_sends s
                     WHERE s.message_id = messages.id
                     ORDER BY s.minted_at_ms ASC
                     LIMIT 1)
                 WHERE id IN (SELECT message_id FROM structured_mail_sends);
                 COMMIT;`
              : `ALTER TABLE ${table} ADD COLUMN ${column} TEXT`
          )
        }
      }
    }
    createRunCoordinatorAddressTriggers(this.db)
    createPeerRunQueueTriggers(this.db)
    backfillFederatedStubHomeRuns(this.db)
    // After every open step that creates Runs, before any step that deletes work.
    installRemovedWorkCapture(this.db, removedWorkCaptureWasIntact)
    backfillStructuredWorkerOrcaSessionIds(this.db)
    this.db.exec(`
      DROP INDEX IF EXISTS idx_dispatch_creator_account_work;
      CREATE INDEX IF NOT EXISTS idx_dispatch_contexts_run ON dispatch_contexts(run_id);
      CREATE INDEX IF NOT EXISTS idx_question_threads_run ON question_threads(run_id);
      CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_origin
        ON worker_terminal_resources(origin_dispatch_id);
      CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_unreleased_minted
        ON worker_terminal_resources(owner_dispatch_id) WHERE ${UNRELEASED_MINTED_WORKER_TERMINAL_SQL};
      CREATE INDEX IF NOT EXISTS idx_attempt_observation_facts_task
        ON attempt_observation_facts(task_id);
      CREATE INDEX IF NOT EXISTS idx_message_dispatch_provenance_dispatch
        ON message_dispatch_provenance(dispatch_id);
      CREATE INDEX IF NOT EXISTS idx_peer_questions_out_thread
        ON peer_questions_out(conversation_id, COALESCE(thread_id, message_id), awaiting);
      CREATE INDEX IF NOT EXISTS idx_remote_run_links_run ON remote_run_links(run_id);
      CREATE INDEX IF NOT EXISTS idx_remote_placements_run ON remote_placements(run_id);
      CREATE INDEX IF NOT EXISTS idx_worker_dispatches_agent_terminal_handle
        ON worker_dispatches(agent_terminal_handle) WHERE agent_terminal_handle IS NOT NULL;
      ${STARTING_WORKER_TERMINAL_INDEX_SQL};
      ${WORKER_DISPATCH_WORKTREE_INDEX_SQL};
      CREATE INDEX IF NOT EXISTS idx_remote_dispatch_attachments_worktree
        ON remote_dispatch_attachments(worktree_id) WHERE worktree_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_attempt_observation_facts_liveness
        ON attempt_observation_facts(dispatch_id) WHERE facet = 'liveness';
      CREATE INDEX IF NOT EXISTS idx_dispatch_creator_mailbox_work
        ON dispatch_contexts(creator_dispatch_id, status);
      CREATE INDEX IF NOT EXISTS idx_runs_current_coordinator_handle ON runs(coordinator_handle);
      CREATE INDEX IF NOT EXISTS idx_runs_created ON runs(created_at, id);
      -- Named by INDEXED BY in the auto-release deadline read, so it must exist however the file was made.
      CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_auto_release
        ON worker_terminal_resources(auto_release_at) WHERE auto_release_at IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_dispatch_contexts_follow_up_mail
        ON dispatch_contexts(follow_up_mail_at) WHERE follow_up_mail_at IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_runs_current_pane_exact
        ON runs(coordinator_pane_key) WHERE legacy = 0 AND coordinator_pane_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_runs_current_pane_leaf
        ON runs(${RUN_PANE_KEY_MATCH_SUFFIX_SQL})
        WHERE legacy = 0 AND coordinator_pane_key IS NOT NULL
          AND instr(coordinator_pane_key, ':') > 1;
      CREATE INDEX IF NOT EXISTS idx_messages_native_account_work
        ON messages(run_id, to_handle, type)
        WHERE read = 0 AND delivered_at IS NULL AND delivery_contract <> 'audit_only';
      CREATE INDEX IF NOT EXISTS idx_messages_native_direct_work
        ON messages(to_handle, type)
        WHERE read = 0 AND delivered_at IS NULL AND delivery_contract <> 'audit_only';
      CREATE INDEX IF NOT EXISTS idx_messages_stop_reports
        ON messages(run_id) WHERE id LIKE 'msg\\_stop\\_%' ESCAPE '\\';
      CREATE INDEX IF NOT EXISTS idx_messages_stop_reports_type_seq
        ON messages(type, sequence DESC) WHERE id LIKE 'msg\\_stop\\_%' ESCAPE '\\';
      DROP INDEX IF EXISTS idx_worker_terminal_resources_handle;
      CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_handle_updated
        ON worker_terminal_resources(terminal_handle, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_incarnation_updated
        ON worker_terminal_resources(process_incarnation, updated_at DESC)
        WHERE process_incarnation IS NOT NULL;
    `)
    reconcileSettledWorkerDispatches(this.db)
    createCoordinatorMailRoutingTrigger.call(this as unknown as OrchestrationDb)
    rememberCurrentRunCoordinatorHandles.call(this as unknown as OrchestrationDb)
    this.changeBus = new OrchestrationDbChangeBus({
      isClosed: () => this.closed,
      isInTransaction: () => this.db.isTransaction,
      resolveCreatorSessionId: (dispatchId) =>
        (this as unknown as OrchestrationDb).getDispatchContextById(dispatchId)
          ?.creator_orca_session_id ?? null
    })
    installWorkerStatusNotice(
      this.db,
      (dispatchId, change) => {
        this.idleShrink.schedule(this.getShrinkableDb)
        if (this.workerStatusNoticeSuppressedDepth > 0) {
          return
        }
        if (dispatchId) {
          revokeAgentSessionPublicationFences([JSON.stringify(['worker', dispatchId])])
        }
        this.workerStatusListener?.(dispatchId, change)
        this.changeBus.recordWorkerStatus(dispatchId, change)
      },
      (runId, change) => {
        this.idleShrink.schedule(this.getShrinkableDb)
        this.changeBus.recordRunChanged(runId, change)
      }
    )
    hardenOrchestrationDatabaseFiles(dbPath)
    this.idleShrink.schedule(this.getShrinkableDb)
  }

  /** Subscribes to coalesced post-commit DB change batches. */
  onChangeEvents(listener: OrchestrationDbChangeListener): () => void {
    return this.changeBus.subscribe(listener)
  }

  /** Flushes queued change events synchronously when no transaction is open. */
  flushChangeEvents(): void {
    this.changeBus.flush()
  }

  /** Pushes whether consumers currently care about mailRead events. */
  setMailReadWanted(wanted: boolean): void {
    this.mailReadWantedFlag = wanted
  }

  /** Whether consuming reads should capture mailbox names for post-commit mailRead events. */
  wantsMailReadEvents(): boolean {
    return this.mailReadWantedFlag && this.changeBus.hasListeners()
  }

  /** Collects dispatch writes synchronously for a single DB mutation scope. */
  withDispatchWriteCollector<T>(collector: DispatchWriteCollector, run: () => T): T {
    return this.changeBus.withDispatchWriteCollector(collector, run)
  }

  emitMailHandBack(handBack: MailHandBack): void {
    this.changeBus.recordMailHandBack(handBack)
  }

  emitMailRead(mailboxes: readonly string[]): void {
    this.changeBus.recordMailRead(mailboxes)
  }

  emitWorkerTerminalAutoReleaseChanged(): void {
    this.changeBus.recordWorkerTerminalAutoRelease()
  }

  emitFederatedWorkersChanged(dispatchIds: readonly string[]): void {
    this.changeBus.recordFederatedWorkers(dispatchIds)
  }

  /** Runs a write without firing worker-status triggers (used for heartbeat-only timestamp updates). */
  withoutWorkerStatusNotice<T>(operation: () => T): T {
    this.workerStatusNoticeSuppressedDepth += 1
    try {
      return operation()
    } finally {
      this.workerStatusNoticeSuppressedDepth -= 1
      if (!this.closed) {
        this.idleShrink.schedule(this.getShrinkableDb)
      }
    }
  }

  /** Runs once, just before the connection closes; returns its removal. */
  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  close(): void {
    this.closed = true
    this.idleShrink.clear()
    this.changeBus.clear()
    for (const listener of this.closeListeners) {
      listener()
    }
    this.closeListeners.clear()
    this.db.close()
  }
}

export type OrchestrationDb = OrchestrationDbCore & OrchestrationDbMethods

/** Only the connection: what read queries need, so a reader thread's read-only one runs them too. */
export type OrchestrationDbConnection = Pick<OrchestrationDb, 'db'>

attachOrchestrationDbMethods(OrchestrationDbCore)

// Prototype installation supplies the methods modeled by this construct type.
export const OrchestrationDb = OrchestrationDbCore as new (
  dbPath: (string & {}) | ':memory:'
) => OrchestrationDb

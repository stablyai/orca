import { CrewChanges } from '../crew/crew-changes'
import Database from '../../../sqlite/sync-database'
import { SqliteIdleShrinkTimer } from '../../../sqlite/row-cache/sqlite-idle-shrink-timer'
import { attachOrchestrationDbMethods } from './attach-orchestration-db-methods'
import type { MailHandBack } from './messages/helper-mailbox-hand-back'
import { hardenOrchestrationDatabaseFiles } from './database-file-permissions'
import { backfillFederatedStubHomeRuns } from './federation/federated-stub-home-run-backfill'
import { migratePairedServerAccessFromAllowances } from './federation/paired-server-access-migration'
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
import { installOrchestrationCacheRevisions } from './cache-revisions/orchestration-cache-revisions'
import { installUnreadWorkerReportDispatchesSchema } from './messages/unread-worker-report-dispatches-schema'
import { installOpenBotRequestsSchema } from './bot-requests/bot-request-open-index'
import { RETIRE_ALLOW_REASON_MAIL_TRIGGER_SQL } from './messages/approval-reason-mail'
import { WorkerDockSourcePresence } from './worker-dock-source-presence'

class OrchestrationDbCore {
  readonly crewChanges = new CrewChanges()
  db: Database.Database
  // Keep the 32 MiB page cache warm across active read-heavy periods; shrink after 5m of write idleness.
  private readonly idleShrink = new SqliteIdleShrinkTimer(5 * 60_000)
  private readonly getShrinkableDb = (): Database.Database | null => (this.closed ? null : this.db)
  readonly workerDockSources: WorkerDockSourcePresence

  // Cache Dispatch emptiness to skip per-terminal queries on 16ms graph ticks for users without orchestration.
  hasAnyDispatchContextsCache: boolean | undefined
  // Cache chart-backed runs emptiness to skip SQL queries when no run uses an orchestration chart.
  hasAnyRunBlueprintsCache: boolean | undefined
  // Armed auto-release pane keys, invalidated on any worker_terminal_resources write via TEMP triggers.
  armedAutoReleasePaneKeys: Set<string> | null = null
  localMutationCallerFingerprint: string | undefined
  // Restart recovery reads durable re-armed rows; only the post-transaction notification queue is in memory.
  pendingMailHandBacks: MailHandBack[] = []
  /** The runtime's wake for mail a settlement handed to a Run, called once the transaction ends. */
  mailHandBackListener: ((handBack: MailHandBack) => void) | undefined
  /** Told after a Run binds or changes its coordinator so pending gone reports and escalations redrive. */
  runCoordinatorBoundListener: ((runId: string) => void) | undefined
  /** Told which mailboxes mail was read from, after the consuming write commits. */
  mailReadListener: ((mailboxes: string[]) => void) | undefined
  /** Whether that listener wants reads now; false skips reading which mailboxes they came from. */
  mailReadWanted: () => boolean = () => true
  /** The runtime's auto-release timer, re-armed whenever a deadline moves. */
  workerTerminalAutoReleaseListener: (() => void) | undefined
  /** Told, with its id, of every change to what places or shows a Dispatch (see worker-status-notice),
   *  by any writer; bots' chats trees and Activity re-read on it. */
  workerStatusListener: ((dispatchId: string | null, change: DispatchRowChange) => void) | undefined
  /** Set by a crew-notified mutation while it runs, to learn which Dispatches it wrote. */
  crewDispatchNotice: ((dispatchId: string | null, change: DispatchRowChange) => void) | undefined
  /** Told of the creating chat session whenever one of its Dispatches or workers is written. */
  sessionWorkersListener: ((sessionId: string) => void) | undefined
  /** Told when a paired server's answer for these Dispatches' workers changed; no row was written. */
  federatedWorkersListener: ((dispatchIds: readonly string[]) => void) | undefined
  /** Told after a mutation receipt write commits so write-triggered WAL checkpointing can probe. */
  receiptWriteListener: (() => void) | undefined
  private closed = false
  private readonly closeListeners = new Set<() => void>()
  private changedDispatchIds: Set<string> | null = null
  private workerStatusNoticeSuppressedDepth = 0
  private workerProgressOnlyNoticeDepth = 0
  /** The user's auto-close switch; this runtime's choice also governs the remote workers it coordinates. */
  workerAutoReleaseEnabled: (() => boolean) | undefined
  /** PTYs whose pointers were released this session; title edges skip the release write for them. */
  readonly releasedPointerPtyIds = new Set<string>()
  /** In-memory listeners woken when `orchestration.brief` stamps `brief_fetched_at`. */
  readonly briefFetchedListeners = new Map<string, Set<(fetchedAt: string) => void>>()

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
    migratePairedServerAccessFromAllowances(this.db)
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
      ['message_dispatch_provenance', ['sender_snapshot']],
      ['orchestration_run_blueprints', ['launch_worktree_id']]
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
      DROP INDEX IF EXISTS idx_dispatch_creator_account_work; DROP INDEX IF EXISTS idx_worker_terminal_resources_unreleased_minted;
      CREATE INDEX IF NOT EXISTS idx_dispatch_contexts_run ON dispatch_contexts(run_id);
      CREATE INDEX IF NOT EXISTS idx_dispatch_contexts_active_incarnation
        ON dispatch_contexts(process_incarnation, status)
        WHERE process_incarnation IS NOT NULL AND status IN ('pending', 'dispatched');
      CREATE INDEX IF NOT EXISTS idx_question_threads_run ON question_threads(run_id);
      CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_origin
        ON worker_terminal_resources(origin_dispatch_id);
      CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_sweepable_minted
        ON worker_terminal_resources(owner_dispatch_id) WHERE ${UNRELEASED_MINTED_WORKER_TERMINAL_SQL};
      CREATE INDEX IF NOT EXISTS idx_attempt_observation_facts_task ON attempt_observation_facts(task_id);
      CREATE INDEX IF NOT EXISTS idx_message_dispatch_provenance_dispatch ON message_dispatch_provenance(dispatch_id);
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
      CREATE INDEX IF NOT EXISTS idx_dispatch_active_task ON dispatch_contexts(task_id) WHERE status IN ('pending', 'dispatched');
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
      CREATE INDEX IF NOT EXISTS idx_messages_unread_worker_reports
        ON messages(from_handle, run_id, sequence)
        WHERE read = 0
          AND delivery_contract <> 'audit_only'
          AND type IN ('worker_done', 'escalation', 'merge_ready', 'handoff', 'decision_gate', 'question');
      CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_worktree
        ON worker_terminal_resources(worktree_id) WHERE worktree_id IS NOT NULL;
      DROP INDEX IF EXISTS idx_worker_terminal_resources_handle;
      CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_handle_updated
        ON worker_terminal_resources(terminal_handle, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_incarnation_updated
        ON worker_terminal_resources(process_incarnation, updated_at DESC)
        WHERE process_incarnation IS NOT NULL;
      -- Named by INDEXED BY in the dispatch-link joins, so they must exist however the file was made.
      CREATE INDEX IF NOT EXISTS idx_tasks_id_title
        ON tasks(id, task_title, display_name);
      CREATE INDEX IF NOT EXISTS idx_worker_dispatches_dispatch_worktree
        ON worker_dispatches(dispatch_id, worktree_id);
      CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_owner_worktree
        ON worker_terminal_resources(owner_dispatch_id, worktree_id);
      -- Named by INDEXED BY in listUnreadBotRequests, so they must exist however the file was made.
      CREATE INDEX IF NOT EXISTS idx_bot_requests_to_bot
        ON bot_requests(to_bot_id, message_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_unread_id
        ON messages(id) WHERE read = 0;
      ${RETIRE_ALLOW_REASON_MAIL_TRIGGER_SQL}
    `)
    installUnreadWorkerReportDispatchesSchema(this.db)
    installOpenBotRequestsSchema(this.db)
    reconcileSettledWorkerDispatches(this.db)
    createCoordinatorMailRoutingTrigger.call(this as unknown as OrchestrationDb)
    rememberCurrentRunCoordinatorHandles.call(this as unknown as OrchestrationDb)
    installOrchestrationCacheRevisions(this.db)
    installWorkerStatusNotice(
      this.db,
      (dispatchId, change) => {
        this.idleShrink.schedule(this.getShrinkableDb)
        if (this.workerStatusNoticeSuppressedDepth > 0) {
          return
        }
        const effectiveChange: DispatchRowChange =
          change === 'written' && this.workerProgressOnlyNoticeDepth > 0 ? 'progress' : change
        if (dispatchId) {
          revokeAgentSessionPublicationFences([JSON.stringify(['worker', dispatchId])])
        }
        this.workerStatusListener?.(dispatchId, effectiveChange)
        this.crewDispatchNotice?.(dispatchId, effectiveChange)
        if (dispatchId) {
          this.noteWorkerChanged(dispatchId)
        }
      },
      () => {
        this.armedAutoReleasePaneKeys = null
      }
    )
    hardenOrchestrationDatabaseFiles(dbPath)
    this.idleShrink.schedule(this.getShrinkableDb)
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

  /** Runs a progress-note-only update so listeners refresh progress displays without fleet-wide rebuilds. */
  withProgressOnlyWorkerStatusNotice<T>(operation: () => T): T {
    this.workerProgressOnlyNoticeDepth += 1
    try {
      return operation()
    } finally {
      this.workerProgressOnlyNoticeDepth -= 1
    }
  }

  /** After the writes that fired it, so the read sees committed rows and never runs inside a trigger;
   *  one read per Dispatch per tick, one notice per session. */
  private noteWorkerChanged(dispatchId: string): void {
    if (!this.sessionWorkersListener) {
      return
    }
    if (this.changedDispatchIds) {
      this.changedDispatchIds.add(dispatchId)
      return
    }
    const changed = new Set([dispatchId])
    this.changedDispatchIds = changed
    queueMicrotask(() => {
      this.changedDispatchIds = null
      if (this.closed) {
        return
      }
      const db = this as unknown as OrchestrationDb
      const sessions = new Set<string>()
      for (const id of changed) {
        const sessionId = db.getDispatchContextById(id)?.creator_orca_session_id
        if (sessionId) {
          sessions.add(sessionId)
        }
      }
      for (const sessionId of sessions) {
        this.sessionWorkersListener?.(sessionId)
      }
    })
  }

  /** Runs once, just before the connection closes; returns its removal. */
  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  close(): void {
    this.closed = true
    this.idleShrink.clear()
    for (const listener of this.closeListeners) {
      listener()
    }
    this.closeListeners.clear()
    this.briefFetchedListeners.clear()
    this.armedAutoReleasePaneKeys = null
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

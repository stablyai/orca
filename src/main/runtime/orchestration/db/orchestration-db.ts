import { CrewChanges } from '../crew/crew-changes'
import Database from '../../../sqlite/sync-database'
import { isSqliteCorruption } from '../../../sqlite/sqlite-read-failure'
import { isUnusableDatabaseError } from '../../../sqlite/versioned-cache-database'
import { SqliteIdleShrinkTimer } from '../../../sqlite/row-cache/sqlite-idle-shrink-timer'
import { attachOrchestrationDbMethods } from './attach-orchestration-db-methods'
import type { MailHandBack } from './messages/helper-mailbox-hand-back'
import { hardenOrchestrationDatabaseFiles } from './database-file-permissions'
import { setAsideUnusableOrchestrationDb } from './orchestration-db-file'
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
import { reconcileTakenOverLegacyCoordinatorMail } from './runs/legacy-coordinator-mail-takeover'
import { createTables } from './schema/create-tables'
import { createPeerRunQueueTriggers } from './peer-runs/peer-run-queue-sql'
import { migrate } from './schema/migrate'
import { backfillStructuredWorkerOrcaSessionIds } from './schema/structured-worker-orca-session-backfill'
import { reconcileSettledWorkerDispatches } from './worker-dispatch/worker-dispatch-settlement'
import { installWorkerTerminalPriorOwnerIndex } from './worker-terminal/worker-terminal-prior-owner-index'
import { installWorkerTerminalReleaseAttempts } from './worker-terminal/worker-terminal-release-attempt'
import { installWorkerStatusNotice, type DispatchRowChange } from './worker-status-notice'
import { refreshOutstandingDeliveryTrigger } from './schema/migrate-v41'
import { revokeAgentSessionPublicationFences } from '../../agent-session/agent-session-publication-fence'
import {
  ensurePostMigrationColumns,
  ensureRuntimeIndexesAndTriggers
} from './schema/ensure-runtime-schema-indexes'
import { installWorkerDockSchema } from './schema/worker-dock-schema'
import { installOrchestrationCacheRevisions } from './cache-revisions/orchestration-cache-revisions'
import { installUnreadWorkerReportDispatchesSchema } from './messages/unread-worker-report-dispatches-schema'
import { installOpenBotRequestsSchema } from './bot-requests/bot-request-open-index'
import { BotGroupDb } from './bot-groups/bot-group-store-db'
import { BotConversationActsForStore } from './bot-requests/bot-conversation-acts-for-store'
import { BotRequestOutcomeStore } from './bot-requests/bot-request-outcomes'
import { BotRequestStore } from './bot-requests/bot-request-store'
import { BotRunResendStore } from './bot-requests/bot-run-resend-store'
import { PeerMailStore } from './federation/peer-mail-store'
import { MailWakeAttemptStore } from './messages/mail-wake-attempt-store'
import { StructuredMailSendStore } from './messages/structured-mail-send-store'
import { MutationReceiptStore } from './mutation-receipts/mutation-receipt-store'
import { PeerRunStore } from './peer-runs/peer-run-store'
import { WorkerDockSourcePresence } from './worker-dock-source-presence'
import { registerOrchestrationDbClass } from './orchestration-db-class'

class OrchestrationDbCore {
  readonly crewChanges = new CrewChanges()
  workerStatusRevision = 0
  db!: Database.Database
  // Keep the 32 MiB page cache warm across active reads and writes; shrink after 60s of idleness.
  private readonly idleShrink = new SqliteIdleShrinkTimer(60_000)
  private readonly getShrinkableDb = (): Database.Database | null => (this.closed ? null : this.db)
  workerDockSources!: WorkerDockSourcePresence

  // Cache Dispatch emptiness to skip per-terminal queries on 16ms graph ticks for users without orchestration.
  hasAnyDispatchContextsCache: boolean | undefined
  // Invalidated on any worker_terminal_resources write via TEMP triggers.
  armedAutoReleasePaneIdentities: Set<string> | null = null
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

  readonly botGroups: BotGroupDb
  readonly botRequests: BotRequestStore
  readonly botRequestOutcomes: BotRequestOutcomeStore
  readonly botConversationActsFor: BotConversationActsForStore
  readonly botRunResends: BotRunResendStore
  readonly mailWakeAttempts: MailWakeAttemptStore
  readonly structuredMailSends: StructuredMailSendStore
  readonly peerMail: PeerMailStore
  readonly peerRuns: PeerRunStore
  readonly mutationReceipts: MutationReceiptStore

  constructor(dbPath: (string & {}) | ':memory:') {
    try {
      this.open(dbPath)
    } catch (error) {
      if (dbPath === ':memory:' || !(isSqliteCorruption(error) || isUnusableDatabaseError(error))) {
        this.db?.close()
        throw error
      }
      // Every later access would throw too and quit the app at each launch; keep the bytes for recovery.
      const aside = setAsideUnusableOrchestrationDb(dbPath, () => this.db?.close())
      console.warn(
        `[orchestration] unreadable database moved to ${aside}; starting a new one`,
        error
      )
      const failed = this.db
      try {
        this.open(dbPath)
      } catch (retryError) {
        // The replacement may have opened before init failed; the caller never receives it to close.
        if (this.db !== failed) {
          this.db?.close()
        }
        throw retryError
      }
    }
    // After the open, which may have replaced the connection.
    const { db } = this
    const orchestration = this as unknown as OrchestrationDb
    this.botGroups = new BotGroupDb(db)
    this.botRequests = new BotRequestStore(db, orchestration)
    this.botRequestOutcomes = new BotRequestOutcomeStore(db, orchestration)
    this.botConversationActsFor = new BotConversationActsForStore(db)
    this.botRunResends = new BotRunResendStore(db)
    this.mailWakeAttempts = new MailWakeAttemptStore(db)
    this.structuredMailSends = new StructuredMailSendStore(db, orchestration)
    this.peerMail = new PeerMailStore(db, orchestration)
    this.peerRuns = new PeerRunStore(db, orchestration)
    this.mutationReceipts = new MutationReceiptStore(
      db,
      () => this.receiptWriteListener?.(),
      () => this.crewChanges.notify()
    )
  }

  private open(dbPath: string): void {
    this.db = new Database(dbPath, { timeout: 5000 })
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
      PRAGMA analysis_limit = 400;
      PRAGMA optimize = 0x10002;
    `)
    createTables(this.db)
    // Read before migrate, which drops the capture triggers it may need to rebuild around.
    const removedWorkCaptureWasIntact = isRemovedWorkCaptureIntact(this.db)
    migrate(this as unknown as OrchestrationDb)
    migratePairedServerAccessFromAllowances(this.db)
    installWorkerDockSchema(this.db)
    this.workerDockSources = new WorkerDockSourcePresence(this.db)
    refreshOutstandingDeliveryTrigger(this.db)
    installWorkerTerminalPriorOwnerIndex(this)
    installWorkerTerminalReleaseAttempts(this)
    ensurePostMigrationColumns(this.db)
    createRunCoordinatorAddressTriggers(this.db)
    createPeerRunQueueTriggers(this.db)
    backfillFederatedStubHomeRuns(this.db)
    // After every open step that creates Runs, before any step that deletes work.
    installRemovedWorkCapture(this.db, removedWorkCaptureWasIntact)
    backfillStructuredWorkerOrcaSessionIds(this.db)
    ensureRuntimeIndexesAndTriggers(this.db)
    installUnreadWorkerReportDispatchesSchema(this.db)
    installOpenBotRequestsSchema(this.db)
    reconcileSettledWorkerDispatches(this.db)
    createCoordinatorMailRoutingTrigger(this.db)
    rememberCurrentRunCoordinatorHandles(this.db)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attached schema methods are installed before any DB instance is constructed.
    const self = this as unknown as OrchestrationDb
    // Reconcile any legacy_direct mail written during a downgrade before legacy workers resume.
    reconcileTakenOverLegacyCoordinatorMail.call(self)
    installOrchestrationCacheRevisions(this.db)
    installWorkerStatusNotice(
      this.db,
      (dispatchId, change) => {
        this.idleShrink.schedule(this.getShrinkableDb)
        if (this.workerStatusNoticeSuppressedDepth > 0) {
          return
        }
        this.workerStatusRevision++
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
        this.armedAutoReleasePaneIdentities = null
      }
    )
    hardenOrchestrationDatabaseFiles(dbPath)
    this.db.onActivity(() => this.idleShrink.noteActivity(this.getShrinkableDb))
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

  get isClosed(): boolean {
    return this.closed
  }

  /** Runs once, just before the connection closes; returns its removal. */
  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  close(): void {
    this.closed = true
    this.db.onActivity(null)
    this.idleShrink.clear()
    for (const listener of this.closeListeners) {
      listener()
    }
    this.closeListeners.clear()
    this.briefFetchedListeners.clear()
    this.armedAutoReleasePaneIdentities = null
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

registerOrchestrationDbClass(OrchestrationDb)

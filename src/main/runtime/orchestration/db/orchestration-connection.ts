import Database from '../../../sqlite/sync-database'
import { SqliteIdleShrinkTimer } from '../../../sqlite/row-cache/sqlite-idle-shrink-timer'
import { revokeAgentSessionPublicationFences } from '../../agent-session/agent-session-publication-fence'
import { CrewChanges } from '../crew/crew-changes'
import type { MailHandBack } from './messages/helper-mailbox-hand-back'
import type { WorkerDockSourcePresence } from './worker-dock-source-presence'
import {
  installWorkerStatusNotice,
  type DispatchRowChange,
  type DispatchRowNotice
} from './worker-status-notice'

/** The open connection, what it remembers between calls, and who it tells about changes. */
export abstract class OrchestrationConnection {
  readonly crewChanges = new CrewChanges()
  workerStatusRevision = 0
  // Initialize slots up front so subclasses never mutate OrchestrationConnection's shape on connect().
  db: Database.Database = undefined!
  // Keep the 32 MiB page cache warm across active reads and writes; shrink after 60s of idleness.
  private readonly idleShrink = new SqliteIdleShrinkTimer(60_000)
  private readonly getShrinkableDb = (): Database.Database | null => (this.closed ? null : this.db)
  workerDockSources: WorkerDockSourcePresence = undefined!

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
  workerStatusListener: DispatchRowNotice | undefined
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

  /** The chat session that created a Dispatch, if one did. */
  protected abstract creatorSessionOf(dispatchId: string): string | null | undefined

  protected connect(dbPath: string): void {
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
  }

  protected installNotices(): void {
    installWorkerStatusNotice(
      this.db,
      (dispatchId, change, workerSessionId) => {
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
        this.workerStatusListener?.(dispatchId, effectiveChange, workerSessionId)
        this.crewDispatchNotice?.(dispatchId, effectiveChange)
        if (dispatchId) {
          this.noteWorkerChanged(dispatchId)
          this.noteRemoteDockChanged(dispatchId, effectiveChange)
        }
      },
      () => {
        this.armedAutoReleasePaneIdentities = null
      }
    )
  }

  protected watchIdleness(): void {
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

  /** A server-owned Dispatch's chat reads it from remote_dispatches, not worker_dock_facts. */
  private noteRemoteDockChanged(dispatchId: string, change: DispatchRowChange): void {
    const row = this.db
      .prepare(
        'SELECT creator_orca_session_id AS source FROM remote_dispatches WHERE dispatch_id = ?'
      )
      .get(dispatchId)
    if (typeof row?.source === 'string') {
      this.workerDockSources?.invalidate(row.source, change !== 'progress')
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
      const sessions = new Set<string>()
      for (const id of changed) {
        const sessionId = this.creatorSessionOf(id)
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

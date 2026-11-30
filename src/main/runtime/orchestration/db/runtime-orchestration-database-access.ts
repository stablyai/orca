import type { TerminalIdentityReadContext } from '../../terminal/query/terminal-identity-read-context'
import { getWorkerTerminalAutoReleaseScheduler } from '../terminal-authority/release/worker-terminal-auto-release-scheduler'
import { OrchestrationDb } from './orchestration-db'
import { OrchestrationDbMaintenance } from './maintenance/orchestration-db-maintenance'
import { closeOrchestrationReader } from './reader-worker/orchestration-reader-client'
import {
  startOrchestrationDbStartupOpen,
  type OrchestrationDbStartupOpen
} from './startup-open/orchestration-db-startup-open'
import type { IncrementalConversion } from './maintenance/orchestration-db-incremental-conversion'
import { structuredWorkerSession } from '../terminal-authority/structured-sessions/structured-worker-authority'
import { structuredWorkerIdentityFromRow } from '../terminal-authority/structured-sessions/structured-worker-identity'
import { isStructuredWorkerHandle } from '../../../../shared/orchestration/workers/structured-worker-handle'
import { committedHandBackTypes, type MailHandBack } from './messages/helper-mailbox-hand-back'
import { existsSync } from 'node:fs'
import { structuredMailboxCustody } from '../mailbox/routing/structured-session-mail-target'
import { closeOrphanedTerminalApprovals } from '../workers/approvals/terminal-approval-orphans'
import { OrcaRuntimeWithAutomationApiOperations } from '../../workspaces/persisted-surfaces/automation-api-operations'

export abstract class RuntimeOrchestrationDatabaseAccess extends OrcaRuntimeWithAutomationApiOperations {
  private orchestrationDbMaintenance: OrchestrationDbMaintenance | undefined
  private orchestrationDbConversionAllowed = false
  private orchestrationDbClosedForQuit = false
  private orchestrationDbStartupOpen: OrchestrationDbStartupOpen | null = null

  abstract ensureOrchestrationFederationRelay(
    runId?: string,
    options?: { keepAwake?: boolean }
  ): void

  protected abstract scheduleRestoredMessageRepoints(): void
  protected abstract publishSleepingMail(scope?: { mailboxes?: Iterable<string> }): void
  protected abstract owesAnySleepingMail(): boolean

  abstract hasLiveTerminalForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): boolean

  /** Mail a worker left unread when it reported before a restart still continues it. */
  protected abstract continueRestoredWorkerMail(db: OrchestrationDb): void

  /** At startup, once userData is final: opens and migrates an existing file on a worker thread. */
  beginOrchestrationDbStartupOpen(): void {
    if (!this._orchestrationDb && !this.orchestrationDbStartupOpen) {
      const startupOpen = startOrchestrationDbStartupOpen(this.orchestrationDbPath())
      this.orchestrationDbStartupOpen = startupOpen
      if (startupOpen) {
        // Clear a failed startup open once settled so later callers can recover once the fault clears.
        void startupOpen.whenReady.catch(() => {
          if (this.orchestrationDbStartupOpen === startupOpen) {
            this.orchestrationDbStartupOpen = null
          }
        })
      }
    }
  }

  /** True while the startup open worker is still opening or migrating the database. */
  isOrchestrationDbStartupPending(): boolean {
    return this.orchestrationDbStartupOpen?.isPending() ?? false
  }

  /** Awaits the startup open promise so early callers never race or block main on it. */
  async orchestrationDbStartupOpened(): Promise<void> {
    await this.orchestrationDbStartupOpen?.whenReady
  }

  /** Defers a fire-and-forget callback until an in-flight startup open settles; returns true if deferred. */
  deferIfOrchestrationDbStartupPending(run: () => void): boolean {
    if (!this.isOrchestrationDbStartupPending()) {
      return false
    }
    void this.orchestrationDbStartupOpened().then(run, () => {})
    return true
  }

  // Defer until userData is final; tests can inject an in-memory DB.
  getOrchestrationDb(): OrchestrationDb {
    if (this.orchestrationDbClosedForQuit) {
      throw new Error('The orchestration database is closed for quit.')
    }
    if (!this._orchestrationDb) {
      const startupOpen = this.orchestrationDbStartupOpen
      const filename = this.orchestrationDbPath()
      const startupWarmed = startupOpen?.isWarmed() === true
      let db: OrchestrationDb
      try {
        db = new OrchestrationDb(filename, startupWarmed ? { startupWarmed: true } : undefined)
      } finally {
        void startupOpen?.release().finally(() => {
          if (this.orchestrationDbStartupOpen === startupOpen) {
            this.orchestrationDbStartupOpen = null
          }
        })
      }
      this._orchestrationDb = db
      this.orchestrationDbMaintenance = new OrchestrationDbMaintenance(
        db,
        (dispatchId) => isReleasedChatReadable(db, dispatchId),
        {
          isLiveHandle: (handle) => this.isLiveOrchestrationHandle(handle),
          isLivePane: (paneKey) => this.hasLiveTerminalForPaneKey(paneKey),
          waitedMailboxes: () => this.messageWaiters.map.keys()
        },
        filename
      )
      this.orchestrationDbMaintenance.start()
      this.bindMailHandBack(this._orchestrationDb)
      this.bindCrewChanges(this._orchestrationDb)
      this.ensureOrchestrationFederationRelay()
      this.scheduleRestoredMessageRepoints()
      this.bindWorkerTerminalAutoRelease(this._orchestrationDb)
      // Recover deadlines armed before a restart.
      getWorkerTerminalAutoReleaseScheduler(this).rearm()
      this.continueRestoredWorkerMail(this._orchestrationDb)
      // No terminal prompt's hold survives a restart; its card must not stay answerable.
      closeOrphanedTerminalApprovals(this._orchestrationDb)
    }
    return this._orchestrationDb
  }

  /** The database, opened only if it already exists: a profile without one has no mail to redrive. */
  getExistingOrchestrationDb(): OrchestrationDb | null {
    if (this.orchestrationDbClosedForQuit) {
      return null
    }
    return this._orchestrationDb || existsSync(this.orchestrationDbPath())
      ? this.getOrchestrationDb()
      : null
  }

  /** Desktop only: only the desktop quit converts the file. */
  allowOrchestrationDbConversion(): void {
    this.orchestrationDbConversionAllowed = true
  }

  /**
   * At the end of a clean quit or host stop, when no cache can be read again: returns an incremental file's
   * free pages, or, with `convert` on a desktop, switches a small legacy file to incremental auto-vacuum (3 tries per file).
   */
  async maintainOrchestrationDbForQuit(convert: boolean): Promise<IncrementalConversion> {
    // A quit during the startup migration gives it the caller's budget to commit, and the thread's
    // connection is gone before any file swap.
    await this.orchestrationDbStartupOpen?.release()
    const db = this._orchestrationDb
    if (!db || db.db.isTransaction) {
      return { kind: 'none' }
    }
    const filename = this.orchestrationDbPath()
    const { convertToIncrementalAtQuit, legacyLiveBytes, mayConvertAtQuit } =
      await import('./maintenance/orchestration-db-incremental-conversion')
    const liveBytes = legacyLiveBytes(db.db)
    if (liveBytes === null) {
      const reclaimed = await this.orchestrationDbMaintenance?.reclaimFreePagesAtQuit()
      return reclaimed ? { kind: 'reclaimed', ...reclaimed } : { kind: 'none' }
    }
    if (
      !convert ||
      !this.orchestrationDbConversionAllowed ||
      !(await mayConvertAtQuit(filename, liveBytes))
    ) {
      return { kind: 'none' }
    }
    return convertToIncrementalAtQuit(filename, async (childHoldsFile) => {
      // Never reopened: a write through a kept reference now fails instead of waiting on the VACUUM.
      this.orchestrationDbClosedForQuit = true
      this.workerTurnStopReportDeps.usageLimitStall?.dispose()
      this._orchestrationDb = null
      const stopped = this.orchestrationDbMaintenance?.stop() ?? Promise.resolve()
      this.orchestrationDbMaintenance = undefined
      await Promise.all([stopped, closeOrchestrationReader()])
      // As the last connection its close would checkpoint on main; the process exits with it open instead.
      if (childHoldsFile()) {
        db.close()
      }
    })
  }

  /** A reset removed the escalations held workers' reminders keep: none is owed any more. */
  releaseUsageLimitStalls(): void {
    this.workerTurnStopReportDeps.usageLimitStall?.dispose()
  }

  setOrchestrationDb(db: OrchestrationDb): void {
    this.releaseUsageLimitStalls()
    void this.orchestrationDbMaintenance?.stop()
    this.orchestrationDbMaintenance = undefined
    this.orchestrationFederation.resetForDatabaseChange()
    this.mailPointerRepointScheduler.clear()
    this._orchestrationDb = db
    this.bindMailHandBack(db)
    this.bindCrewChanges(db)
    this.ensureOrchestrationFederationRelay()
    this.scheduleRestoredMessageRepoints()
    this.bindWorkerTerminalAutoRelease(db)
  }

  /** Whether anyone can still read this mailbox: a waiter, an open terminal or a reachable chat. */
  private isLiveOrchestrationHandle(handle: string): boolean {
    return (
      this.messageWaiters.has(handle) ||
      this.orchestrationMailboxDeliveryTarget.reachesOpenTerminal(handle) ||
      structuredMailboxCustody(handle, this._orchestrationDb) !== 'elsewhere'
    )
  }

  private bindMailHandBack(db: OrchestrationDb): void {
    db.mailReadListener = (mailboxes) =>
      queueMicrotask(() => {
        if (this._orchestrationDb === db) {
          this.publishSleepingMail({ mailboxes })
        }
      })
    // Nobody asleep: a read can release no sleeping-mail hold, so it costs nothing extra.
    db.mailReadWanted = () => this.owesAnySleepingMail()
    db.mailHandBackListener = (handBack) => this.offerHandedBackMail(db, handBack)
  }

  /** Wakes the Run for helper mail its creator's settlement moved there, once that committed. */
  private offerHandedBackMail(db: OrchestrationDb, handBack: MailHandBack): void {
    // A replaced database's consumers belong to another runtime.
    if (this._orchestrationDb !== db) {
      return
    }
    try {
      if (db.db.isTransaction) {
        this.mailPointerRepointScheduler.schedule(handBack.mailbox)
        return
      }
      // Re-read committed rows so rolled-back settlements wake nobody.
      for (const type of committedHandBackTypes(db, handBack)) {
        this.notifyMessageArrived(handBack.mailbox, type)
      }
    } catch (error) {
      console.warn('[orchestration] failed to offer handed-back helper mail', error)
      this.mailPointerRepointScheduler.schedule(handBack.mailbox)
    }
  }
}

/** Whether a released chat worker's reference read would find its chat on this host. */
function isReleasedChatReadable(db: OrchestrationDb, dispatchId: string): boolean {
  const handle =
    db.getWorkerDispatch(dispatchId)?.agent_terminal_handle ??
    db.getDispatchContextById(dispatchId)?.assignee_handle
  const row =
    handle && isStructuredWorkerHandle(handle) ? db.getWorkerTerminalResourceByHandle(handle) : null
  // From the row, not the identity registry: released workers must stay unregistered.
  const identity = row ? structuredWorkerIdentityFromRow(row) : null
  return identity !== null && structuredWorkerSession(identity).kind === 'here'
}

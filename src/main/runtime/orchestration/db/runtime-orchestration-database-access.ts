import type { TerminalIdentityReadContext } from '../../terminal/query/terminal-identity-read-context'
import { getWorkerTerminalAutoReleaseScheduler } from '../terminal-authority/release/worker-terminal-auto-release-scheduler'
import { OrchestrationDb } from './orchestration-db'
import { OrchestrationDbMaintenance } from './maintenance/orchestration-db-maintenance'
import { closeOrchestrationReader } from './reader-worker/orchestration-reader-client'
import type { IncrementalConversion } from './maintenance/orchestration-db-incremental-conversion'
import { structuredWorkerSession } from '../terminal-authority/structured-sessions/structured-worker-authority'
import { structuredWorkerIdentityFromRow } from '../terminal-authority/structured-sessions/structured-worker-identity'
import { isStructuredWorkerHandle } from '../../../../shared/orchestration/workers/structured-worker-handle'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../shared/agent-session/identity/orca-session-address-prefix'
import { committedHandBackTypes, type MailHandBack } from './messages/helper-mailbox-hand-back'
import { listUndecidedGoneWorkersForRun } from './worker-presence/worker-presence-store'
import { reconsiderWorkerRest } from '../workers/turn-stops/worker-presence-report'
import { existsSync } from 'node:fs'
import { structuredMailboxCustody } from '../mailbox/routing/structured-session-mail-target'
import { closeOrphanedTerminalApprovals } from '../workers/approvals/terminal-approval-orphans'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { createRuntimeRestoredMailRedrive } from '../mailbox/notifications/restored-mail-redrive'
import { OrcaRuntimeWithAutomationApiOperations } from '../../workspaces/persisted-surfaces/automation-api-operations'

export abstract class RuntimeOrchestrationDatabaseAccess extends OrcaRuntimeWithAutomationApiOperations {
  private orchestrationDbMaintenance: OrchestrationDbMaintenance | undefined
  private orchestrationDbConversionAllowed = false
  private orchestrationDbClosedForQuit = false
  private readonly pendingCoordinatorBindRedrives = new Set<string>()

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

  // Defer until userData is final; tests can inject an in-memory DB.
  getOrchestrationDb(): OrchestrationDb {
    if (this.orchestrationDbClosedForQuit) {
      throw new Error('The orchestration database is closed for quit.')
    }
    if (!this._orchestrationDb) {
      const filename = this.orchestrationDbPath()
      const db = new OrchestrationDb(filename)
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

  /** Offers restored mail a few mailboxes at a time; stops on DB close or host shutdown. */
  private readonly restoredMailRedrive = createRuntimeRestoredMailRedrive({
    hasDb: () => this._orchestrationDb !== null,
    closedForQuit: () => this.orchestrationDbClosedForQuit,
    resolveTarget: (handle) => this.resolveStructuredMailboxTarget(handle),
    deliver: (handle) => this.orchestrationMailboxNotifications.deliverRestoredForHandle(handle)
  })

  stopRestoredMailRedrive(): void {
    this.restoredMailRedrive.stop()
  }

  /** A database opened before chats could be resolved repointed no chat's mail: redo that once. One not
   *  open yet repoints when it opens, with chats resolvable, so it is neither opened nor repointed here. */
  redriveRestoredStructuredMail(): void {
    const db = this._orchestrationDb
    if (!db || this.orchestrationDbClosedForQuit || isHostShuttingDown()) {
      return
    }
    try {
      // Only mailboxes a chat can hold: a terminal's mail and routing did not change with the chat host.
      const handles = new Set([
        ...db.getUndeliveredUnreadMailboxHandles(),
        ...db.getStructuredMailSendMailboxes()
      ])
      this.restoredMailRedrive.start(
        [...handles].filter(
          (handle) =>
            handle.startsWith('dispatch:') ||
            handle.startsWith('run:') ||
            handle.startsWith(ORCA_SESSION_ADDRESS_PREFIX) ||
            isStructuredWorkerHandle(handle)
        )
      )
    } catch (error) {
      console.warn('[orchestration] restored chat mail was not redriven', error)
    }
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
    this.restoredMailRedrive.stop()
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
      this.restoredMailRedrive.stop()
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
    this.restoredMailRedrive.stop()
    this.pendingCoordinatorBindRedrives.clear()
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
    db.runCoordinatorBoundListener = (runId) => {
      this.scheduleRunCoordinatorBindRedrive(db, runId)
    }
  }

  private scheduleRunCoordinatorBindRedrive(
    db: OrchestrationDb,
    runId: string,
    yieldEventLoop = false
  ): void {
    if (this.pendingCoordinatorBindRedrives.has(runId)) {
      return
    }
    this.pendingCoordinatorBindRedrives.add(runId)
    const run = () => {
      this.pendingCoordinatorBindRedrives.delete(runId)
      if (this._orchestrationDb === db) {
        this.redriveRunAfterCoordinatorBind(db, runId)
      }
    }
    if (yieldEventLoop) {
      setImmediate(run)
    } else {
      queueMicrotask(run)
    }
  }

  /** Re-drives retained gone reports and pending Run escalations when a coordinator attaches or takes over. */
  private redriveRunAfterCoordinatorBind(db: OrchestrationDb, runId: string): void {
    if (this._orchestrationDb !== db || this.orchestrationDbClosedForQuit || isHostShuttingDown()) {
      return
    }
    try {
      const mailbox = `run:${runId}`
      const pendingEscalationId = firstPendingRunEscalationId(db, mailbox)
      const notified = new Map<string, { type: string; id?: string }>()
      const coalescedDeps = {
        ...this.workerTurnStopReportDeps,
        notify: (handle: string, type: string, id?: string) => {
          if (!notified.has(handle)) {
            notified.set(handle, { type, id })
          }
        }
      }
      const dispatches = listUndecidedGoneWorkersForRun(db, runId, GONE_REDRIVE_CHUNK_LIMIT)
      let progressed = false
      for (const dispatchId of dispatches) {
        if (reconsiderWorkerRest(db, dispatchId, coalescedDeps)) {
          progressed = true
        }
      }
      if (pendingEscalationId && !notified.has(mailbox)) {
        notified.set(mailbox, { type: 'escalation', id: pendingEscalationId })
      }
      for (const [handle, mail] of notified) {
        this.orchestrationMailboxNotifications.notifyWorkerReport(handle, mail.type, mail.id)
      }
      if (dispatches.length === GONE_REDRIVE_CHUNK_LIMIT && progressed) {
        this.scheduleRunCoordinatorBindRedrive(db, runId, true)
      }
    } catch (error) {
      console.warn(
        '[orchestration] failed to redrive Run escalations after coordinator bind',
        runId,
        error
      )
    }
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

const GONE_REDRIVE_CHUNK_LIMIT = 25

function firstPendingRunEscalationId(db: OrchestrationDb, mailbox: string): string | null {
  const row = db.db
    .prepare(
      `SELECT id FROM messages INDEXED BY idx_messages_native_direct_work
        WHERE to_handle = ?
          AND type = 'escalation'
          AND read = 0
          AND delivered_at IS NULL
          AND delivery_contract <> 'audit_only'
          AND delivery_contract = 'current_delivery'
          AND pointer_enter_pending = 0
        LIMIT 1`
    )
    .get(mailbox)
  return typeof row?.id === 'string' ? row.id : null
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

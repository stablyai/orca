import { resolveNestedWorkerMaxDepth } from '#shared/orchestration/workers/nested-worker-depth'
import type { AgentActivityOrchestrationResult } from '#shared/rpc-contract/agent-activity/agent-activity-params'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import { OrcaRuntimeWithStateFields } from '../../construction/runtime-construction'
import type { RuntimeCrewReadModelHost } from '../crew/runtime-crew-read-model'
import {
  disposeStrandedWorkerMailMonitor,
  retireStrandedWorkerMailMonitor
} from '../workers/reports/unread-worker-mail-bounce'
import { OrchestrationChangeAnnouncements } from './orchestration-change-announcements'
import { OrchestrationDatabase } from './orchestration-database'
import { orchestrationDbFile } from './orchestration-db-file'
import { whenOrchestrationDbClassLoads } from './orchestration-db-class'
import type { TerminalIdentityReadContext } from '../../terminal/query/terminal-identity-read-context'
import { getWorkerTerminalAutoReleaseScheduler } from '../terminal-authority/release/worker-terminal-auto-release-scheduler'
import type { OrchestrationDb } from './orchestration-db'
import type { IncrementalConversion } from './maintenance/orchestration-db-incremental-conversion'
import { HelperMailHandBack } from '../mailbox/notifications/helper-mail-hand-back'
import type {
  OrchestrationEnvironmentCallOptions,
  OrchestrationWorkerServer
} from '../federation/environment-transport'
import type { RuntimeOrchestrationEnvelope } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RunCoordinatorBindRedrive } from '../mailbox/notifications/run-coordinator-bind-redrive'
import {
  chatMayHoldMailbox,
  structuredMailboxCustody
} from '../mailbox/routing/structured-session-mail-target'
import { closeOrphanedTerminalApprovals } from '../workers/approvals/terminal-approval-orphans'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { createRuntimeRestoredMailRedrive } from '../mailbox/notifications/restored-mail-redrive'
import { ChatWorkerModelWait } from '../workers/turn-stops/chat-worker-model-wait'

export abstract class RuntimeOrchestrationDatabaseAccess extends OrcaRuntimeWithStateFields {
  abstract readonly agentTransitions: Pick<AgentTransitionDetector, 'subscribe'>

  protected readonly orchestrationDatabase = new OrchestrationDatabase({
    path: () => this.orchestrationDbPath(),
    liveness: {
      isLiveHandle: (handle) => this.isLiveOrchestrationHandle(handle),
      isLivePane: (paneKey) => this.hasLiveTerminalForPaneKey(paneKey),
      waitedMailboxes: () => this.messageWaiters.map.keys()
    },
    getItemDispatchHolds: () => this.botItemDispatchHolds,
    startServices: (db) => {
      this.bindOrchestrationReaders(db)
      // Recover deadlines armed before a restart.
      getWorkerTerminalAutoReleaseScheduler(this).rearm()
      this.continueRestoredWorkerMail(db)
      // No terminal prompt's hold survives a restart; its card must not stay answerable.
      closeOrphanedTerminalApprovals(db)
    },
    stopDelivery: () => {
      this.restoredMailRedrive.stop()
      this.mailPointerRepointScheduler.clear()
      disposeStrandedWorkerMailMonitor(this)
    },
    releaseForConversion: () => {
      this.restoredMailRedrive.stop()
      this.disposeChatWorkerModelWaits()
      this.releaseUsageLimitStalls()
    }
  })

  protected get _orchestrationDb(): OrchestrationDb | null {
    return this.orchestrationDatabase.current
  }

  protected set _orchestrationDb(db: OrchestrationDb | null) {
    this.orchestrationDatabase.current = db
  }

  private readonly orchestrationChanges = new OrchestrationChangeAnnouncements({
    getDb: () => this._orchestrationDb,
    getStore: () => this.store,
    readLineageByPaneKey: () => this.agentOrchestrationByPaneKey(),
    workerProgressed: (dispatchId) => this.announceBotWorkerProgress(dispatchId),
    workerStatusChanged: (dispatchId, change) => {
      if (dispatchId !== null) {
        queueMicrotask(() => this.refreshBotBudgetDispatchCoverage(dispatchId))
      }
      this.workerTurnStopReportDeps.usageLimitStall?.retire(dispatchId)
      retireStrandedWorkerMailMonitor(this, () => this._orchestrationDb, dispatchId)
      this.botDispatchChanged(dispatchId, change)
    },
    federatedWorkersChanged: (dispatchIds) => this.botFederatedWorkersChanged(dispatchIds),
    sessionWorkersChanged: (sessionId) => {
      this.notifier?.orchestrationSessionWorkersChanged?.(sessionId)
      this.emitClientEvent({ type: 'orchestrationSessionWorkersChanged', sessionId })
    },
    repliesChanged: () => this.agentProjections.orchestrationReply.invalidate(),
    // Paired desktops re-read this host's worker lineage on it, whether a chat or a terminal created the Dispatch.
    lineageChanged: () => this.emitClientEvent({ type: 'agentOrchestrationChanged' }),
    rearmAutoRelease: () => getWorkerTerminalAutoReleaseScheduler(this).rearm()
  })

  protected readonly chatWorkerModelWait = new ChatWorkerModelWait({
    ...this.workerTurnStopReportDeps,
    getDb: () => this.getExistingOrchestrationDb(),
    isWaitingForQuestion: (dispatchId) => this.messageWaiters.hasQuestionAnswerWait(dispatchId)
  })
  private readonly coordinatorBindRedrive = new RunCoordinatorBindRedrive({
    isCurrentDb: (db) => this._orchestrationDb === db,
    isShuttingDown: () => this.orchestrationDatabase.closedForQuit || isHostShuttingDown(),
    getReportDeps: () => this.workerTurnStopReportDeps,
    notifyWorkerReport: (...mail) =>
      this.orchestrationMailboxNotifications.notifyWorkerReport(...mail)
  })

  private readonly mailHandBack = new HelperMailHandBack({
    getDb: () => this._orchestrationDb,
    publishSleepingMail: (scope) => this.publishSleepingMail(scope),
    owesAnySleepingMail: () => this.owesAnySleepingMail(),
    coordinatorBindRedrive: this.coordinatorBindRedrive,
    scheduleRepoint: (mailbox) => this.mailPointerRepointScheduler.schedule(mailbox),
    notifyMessageArrived: (mailbox, type) => this.notifyMessageArrived(mailbox, type)
  })

  protected abstract refreshBotBudgetDispatchCoverage(dispatchId: string): void
  protected abstract scheduleRestoredMessageRepoints(): void
  protected abstract publishSleepingMail(scope?: { mailboxes?: Iterable<string> }): void
  protected abstract owesAnySleepingMail(): boolean

  abstract hasLiveTerminalForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): boolean

  /** Mail a worker left unread when it reported before a restart still continues it. */
  protected abstract continueRestoredWorkerMail(db: OrchestrationDb): void

  protected orchestrationDbPath(): string {
    return orchestrationDbFile(getAppEnvironment().getPath('userData'))
  }

  /** Receipt-only access: opens the handle without starting maintenance timers or orchestration recovery. */
  getOrchestrationDbForReceipts(): OrchestrationDb {
    return this.orchestrationDatabase.openForReceipts()
  }

  /** Receipt-only access when the database already exists; starts no maintenance timers. */
  getExistingOrchestrationDbForReceipts(): OrchestrationDb | null {
    return this.orchestrationDatabase.openExistingForReceipts()
  }

  getOrchestrationDb(): OrchestrationDb {
    return this.orchestrationDatabase.open()
  }

  /** The database, opened only if it already exists. */
  getExistingOrchestrationDb(): OrchestrationDb | null {
    return this.orchestrationDatabase.openExisting()
  }

  /** For sync hooks that may create the database: writes now, or once its code has loaded. */
  withOrchestrationDb(write: (db: OrchestrationDb) => void): void {
    whenOrchestrationDbClassLoads(() => write(this.getOrchestrationDb()))
  }

  /** A paired computer handed back replies to asks: the asking chats' cards read them again. */
  notifyPeerMailReturned(): void {
    this.notifier?.peerMailReturned?.()
    this.emitClientEvent({ type: 'peerMailReturned' })
  }

  readAgentOrchestrationSince(sinceRevision?: number): AgentActivityOrchestrationResult {
    return this.orchestrationChanges.lineageSince(sinceRevision)
  }

  private announceBotWorkerProgress(dispatchId: string): void {
    // Progress notes only touch active dispatches (never cached in the settled worker cache)
    // and never alter lineage or usage-limit facts.
    const owners = this.botChatTreeIndex?.knownDispatchOwners(dispatchId)
    if (owners?.size !== 0) {
      this.botChangeNotices.changed({
        ...(owners ? { botIds: [...owners] } : {}),
        kinds: ['workers']
      })
    }
  }

  private bindOrchestrationReaders(db: OrchestrationDb): void {
    this.mailHandBack.bind(db)
    this.crewDatabaseWatch.bind(db)
    this.ensureOrchestrationFederationRelay()
    this.scheduleRestoredMessageRepoints()
    this.orchestrationChanges.bind(db)
  }

  getCrewReadModelHost(): RuntimeCrewReadModelHost {
    return {
      crewRuntimeReaders: () => this.crewRuntimeReaders(),
      getOrchestrationDb: () => this._orchestrationDb,
      // Read only while no database is bound: a status wake must not stat the disk.
      hasUnboundOrchestrationDbFile: () =>
        !this._orchestrationDb && this.orchestrationDatabase.fileExists(),
      runtimeId: this.runtimeId,
      getStore: () => this.store,
      crewChanges: this.crewChanges,
      crewStatusFreshness: this.crewStatusFreshness,
      orchestrationDbChanges: this.crewDatabaseWatch.changes,
      agentTransitions: this.agentTransitions,
      // Every list's terminals: a crew shows workers wherever they run.
      onClientEvent: (listener) => this.onClientEvent(listener, { tabLists: 'every' })
    }
  }

  getNestedWorkerMaxDepth(): number {
    return resolveNestedWorkerMaxDepth({
      nestedWorkerMaxDepth: this.store?.getSettings?.()?.nestedWorkerMaxDepth
    })
  }

  /** Offers restored mail a few mailboxes at a time; stops on DB close or host shutdown. */
  protected readonly restoredMailRedrive = createRuntimeRestoredMailRedrive({
    hasDb: () => this._orchestrationDb !== null,
    closedForQuit: () => this.orchestrationDatabase.closedForQuit,
    resolveTarget: (handle) => this.resolveStructuredMailboxTarget(handle),
    deliver: (handle, ordinary) =>
      this.orchestrationMailboxNotifications.deliverRestoredForHandle(handle, ordinary)
  })

  stopRestoredMailRedrive(): void {
    this.restoredMailRedrive.stop()
  }

  /** A database opened before chats could be resolved repointed no chat's mail: redo that once. One not
   *  open yet redrives when it opens, with chats resolvable, so it is neither opened nor redriven here.
   *  `onlyChat` limits a later pass to the chats it names. */
  redriveRestoredStructuredMail(onlyChat?: (sessionId: string | undefined) => boolean): void {
    const db = this._orchestrationDb
    if (
      !db ||
      !this.orchestrationDatabase.servicesStarted ||
      this.orchestrationDatabase.closedForQuit ||
      isHostShuttingDown()
    ) {
      return
    }
    try {
      // Only mailboxes a chat can hold: a terminal's mail and routing did not change with the chat host.
      const handles = new Set([
        ...db.getUndeliveredUnreadMailboxHandles(),
        ...db.structuredMailSends.getStructuredMailSendMailboxes()
      ])
      this.restoredMailRedrive.start(
        [...handles].filter(
          (handle) =>
            chatMayHoldMailbox(handle) &&
            (!onlyChat || onlyChat(this.resolveStructuredMailboxTarget(handle)?.sessionId))
        )
      )
    } catch (error) {
      console.warn('[orchestration] restored chat mail was not redriven', error)
    }
  }

  /** Desktop only: only the desktop quit converts the file. */
  allowOrchestrationDbConversion(): void {
    this.orchestrationDatabase.allowConversion()
  }

  maintainOrchestrationDbForQuit(convert: boolean): Promise<IncrementalConversion> {
    return this.orchestrationDatabase.maintainForQuit(convert)
  }

  /** A reset removed the escalations held workers' reminders keep: none is owed any more. */
  releaseUsageLimitStalls(): void {
    this.workerTurnStopReportDeps.usageLimitStall?.dispose()
    disposeStrandedWorkerMailMonitor(this)
  }

  disposeChatWorkerModelWaits(): void {
    this.chatWorkerModelWait.dispose()
  }

  setOrchestrationDb(db: OrchestrationDb): void {
    this.disposeChatWorkerModelWaits()
    this.releaseUsageLimitStalls()
    this.orchestrationDatabase.replace(db, () => {
      this.orchestrationFederation.resetForDatabaseChange()
      this.mailPointerRepointScheduler.clear()
      this.restoredMailRedrive.stop()
      this.coordinatorBindRedrive.reset()
    })
    this.bindOrchestrationReaders(db)
  }

  /** Whether anyone can still read this mailbox: a waiter, an open terminal or a reachable chat. */
  private isLiveOrchestrationHandle(handle: string): boolean {
    return (
      this.messageWaiters.has(handle) ||
      this.orchestrationMailboxDeliveryTarget.reachesOpenTerminal(handle) ||
      structuredMailboxCustody(handle, this._orchestrationDb) !== 'elsewhere'
    )
  }

  async resolveOrchestrationWorkerServer(selector: string): Promise<OrchestrationWorkerServer> {
    return await this.orchestrationFederation.resolveWorkerServer(selector)
  }

  /** Every server paired to this host; none in a runtime that can't dial servers. */
  listOrchestrationWorkerServers(): Promise<readonly { environmentId: string; name: string }[]> {
    return this.orchestrationFederation.listWorkerServers()
  }

  callOrchestrationWorkerServer(
    selector: string,
    method: string,
    params: unknown,
    timeoutMs?: number,
    envelope?: RuntimeOrchestrationEnvelope,
    internal?: OrchestrationEnvironmentCallOptions
  ): Promise<unknown> {
    return this.orchestrationFederation.callWorkerServer(
      selector,
      method,
      params,
      timeoutMs,
      envelope,
      internal
    )
  }

  async syncOrchestrationFederatedDispatch(dispatchId: string): Promise<void> {
    await this.orchestrationFederation.syncDispatch(dispatchId)
  }

  syncOrchestrationFederatedDispatchAfterCurrent(dispatchId: string): Promise<void> {
    return this.orchestrationFederation.syncDispatchAfterCurrent(dispatchId)
  }

  abstract ensureOrchestrationPeerMailRelay(): void
  protected abstract stopOrchestrationPeerMailRelay(): void

  ensureOrchestrationFederationRelay(runId?: string, options?: { keepAwake?: boolean }): void {
    this.orchestrationFederation.ensureRelay(runId, options)
    this.ensureOrchestrationPeerMailRelay()
  }

  stopOrchestrationFederationRelay(): void {
    this.orchestrationFederation.stopRelay()
    this.stopOrchestrationPeerMailRelay()
  }
}

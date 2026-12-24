import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { LegacyWorkerTerminalRecoveryPlan } from './release/orchestration-legacy-worker-terminal-recovery'
import type { LegacyWorkerTerminalRecoveryResult } from './structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { OrcaRuntimeWithAgentPromptRequestCorrelation as PromptCorrelation } from '../../terminal/input/orca-runtime-agent-prompt-request-correlation'
import type { OrcaRuntimeWithAdoptTerminalOrphansFromInventory as OrphanAdoption } from '../../terminal/adoption/adopt-terminal-orphans-from-inventory'
import { StartupWorkerAuthorityRestore } from './startup-worker-authority-restore'
import {
  LegacyWorkerTerminalAdoption,
  LegacyWorkerTerminalRollback
} from './legacy-worker-terminal-surface'
import type { OrcaRuntimeWithGetStructuredAgentSessionCreateSupport as StructuredSessionStartup } from '../../session-tabs/chat/structured-session-create-support'
import {
  StructuredAgentSessionLaunchContinuationOnce,
  structuredAgentSessionLaunchContinuationDeps
} from '../../agent-session/lifecycle/structured-agent-session-launch-continuation'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { TerminalWorkerTurnStops } from '../workers/turn-stops/terminal-worker-turn-stops'
import { RestartWorkerStopReporter } from '../workers/turn-stops/restart-worker-stop-reporter'
import { UnconfirmedWorkerStartReporter } from '../workers/turn-stops/unconfirmed-worker-start-reporter'
import type { UnconfirmedStartDelivery } from '../workers/turn-stops/unconfirmed-start-evidence'
import { settleRestartCutStart } from '../workers/turn-stops/awaiting-worker-start-report'
import { RestoredTerminalPlacement } from '../../workspaces/persisted-surfaces/restored-terminal-placement'
import type {
  LiveTerminalPlacement,
  LiveTerminalPlacementPorts
} from '../../terminal/adoption/unshown-live-terminal-placement'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { readShutdownReconnectFacts } from '../../terminal/recovery/runtime-shutdown-reconnect-facts'
import type { ShutdownReconnectFacts } from '../../terminal/recovery/shutdown-reconnect-facts'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import { RuntimeOrchestrationDatabaseAccess } from '../db/runtime-orchestration-database-access'

/** What a start does with what the last run left: its terminals, workers and chats. */
export abstract class RuntimeRestartRecovery extends RuntimeOrchestrationDatabaseAccess {
  protected abstract getResolvedWorktreeMap(): Promise<Map<string, ResolvedWorktree>>
  abstract prepareStructuredAgentSessionStartupRestoration(
    ...args: Parameters<StructuredSessionStartup['prepareStructuredAgentSessionStartupRestoration']>
  ): ReturnType<StructuredSessionStartup['prepareStructuredAgentSessionStartupRestoration']>
  abstract projectVisibleStructuredAgentSessionTabs(sessionIds: Iterable<string>): void
  abstract readTerminalAgentPromptAftermath(
    ...args: Parameters<PromptCorrelation['readTerminalAgentPromptAftermath']>
  ): ReturnType<PromptCorrelation['readTerminalAgentPromptAftermath']>
  protected abstract readonly terminalWorkerTurnStops: Pick<
    TerminalWorkerTurnStops,
    'reportRestingPane' | 'backgroundWaits'
  >
  abstract applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  protected abstract notePaneSleeping(paneKey: string): void
  protected abstract clearPaneSleepingStatus(paneKey: string): void
  protected abstract rebuildLeafPtyIndex(): void
  protected abstract getWorkspaceSessionHostIdForWorktree(
    worktreeId: string
  ): WorkspaceSessionPartitionId
  protected abstract getTerminalTopologyRevision(worktreeId: string): number
  protected abstract getPtyDisplayRecord(pty: RuntimePtyWorktreeRecord): RuntimePtyWorktreeRecord
  abstract notifyMobileSessionTabsChanged(worktreeId?: string): void
  protected abstract adoptTerminalOrphansFromInventoryUnderMutation(
    ...args: Parameters<OrphanAdoption['adoptTerminalOrphansFromInventoryUnderMutation']>
  ): ReturnType<OrphanAdoption['adoptTerminalOrphansFromInventoryUnderMutation']>

  readonly startupWorkerAuthority = new StartupWorkerAuthorityRestore()
  /** Settles once this start has continued (or offered) what the last run cut off. */
  readonly structuredAgentSessionLaunchContinuation =
    new StructuredAgentSessionLaunchContinuationOnce()

  protected readonly unconfirmedWorkerStarts = new UnconfirmedWorkerStartReporter({
    reportDeps: this.workerTurnStopReportDeps,
    getDb: () => this.getExistingOrchestrationDb(),
    settleRestartCutStart: (db, dispatchId) => settleRestartCutStart(db, dispatchId, this),
    readTerminal: (handle, options) => this.readTerminal(handle, options),
    readPromptAftermath: (...args) => this.readTerminalAgentPromptAftermath(...args)
  })

  private readonly restartWorkerStops = new RestartWorkerStopReporter({
    launch: this.structuredAgentSessionLaunchContinuation,
    messageWaiters: this.messageWaiters,
    reportDeps: this.workerTurnStopReportDeps,
    getDb: () => this.getExistingOrchestrationDb(),
    getRestartResume: () => this.terminalWorkerRestartResume,
    getTurnStops: () => this.terminalWorkerTurnStops,
    reportUnconfirmedStart: (dispatchId) => this.reportUnconfirmedWorkerStart(dispatchId),
    notifyOffersChanged: () => this.notifier?.restartOffersChanged?.()
  })

  protected readonly restoredTerminals = new RestoredTerminalPlacement({
    getStore: () => this.store,
    terminals: this.terminalIdentity,
    paneOf: (pty) => this.paneOfPty(pty),
    keepsLocalTerminals: () => this.canRecoverPersistentLocalPtysFn(),
    awaitLocalProviderStartup: () => this.ptyController?.awaitLocalPtyProviderStartup?.(),
    refreshInventory: () => this.refreshEveryWorkspaceInventory(),
    isStillBinding: (pty) =>
      this.pendingPtyRegistrationIncarnations.has(pty.ptyId) ||
      this.terminalMutationLock.hasActiveSpawns(worktreeIdentityKey(pty.worktreeId)),
    applyLayoutCommand: (command) => this.applyLayoutCommand(command),
    setPaneSleeping: (paneKey, sleeping) =>
      sleeping ? this.notePaneSleeping(paneKey) : this.clearPaneSleepingStatus(paneKey)
  })

  protected readonly legacyWorkerAdoption = new LegacyWorkerTerminalAdoption({
    getSavedSession: (worktreeId) => {
      const hostId = this.getWorkspaceSessionHostIdForWorktree(worktreeId)
      return (
        this.store?.getWorkspaceSession?.(hostId) ?? this.getWorkspaceSessionForWorktree(worktreeId)
      )
    },
    getTopologyRevision: (worktreeId) => this.getTerminalTopologyRevision(worktreeId),
    adoptOrphans: (request, workspace, inventory) =>
      this.adoptTerminalOrphansFromInventoryUnderMutation(request, workspace, inventory),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getDisplayRecord: (pty) => this.getPtyDisplayRecord(pty),
    getNotifier: () => this.notifier
  })

  protected readonly legacyWorkerRollback = new LegacyWorkerTerminalRollback({
    terminals: this.terminalIdentity,
    leafKeyOf: (tabId, leafId) => this.getLeafKey(tabId, leafId),
    paneKeyOf: (pty) => this.paneOfPty(pty).paneKey,
    rebuildLeafPtyIndex: () => this.rebuildLeafPtyIndex(),
    getMobileTabs: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
    storeMobileTabs: (worktreeId, snapshot) =>
      this.storeMobileSessionSnapshot(worktreeId, snapshot),
    notifyMobileTabsChanged: (worktreeId) => this.notifyMobileSessionTabsChanged(worktreeId),
    noteProcessEnded: (paneKey) => this.reconcileAgentStatusForEndedProcessFn?.([paneKey]),
    getNotifier: () => this.notifier
  })

  /** Continues after startup restoration, whichever path ran it, and off the startup path. A failed
   *  restoration only lets waiters go on, so a retry that reconciles leases still continues. */
  protected continueAfterStartupRestoration(restoration: Promise<void>): Promise<void> {
    const launch = this.structuredAgentSessionLaunchContinuation
    return restoration.then(
      () => {
        const deps = structuredAgentSessionLaunchContinuationDeps(
          getStructuredAgentSessionHost(),
          () => this.store?.getSettings?.()?.nativeChatResumeWorkOnRestart === true
        )
        launch.start(deps)
        if (deps) {
          const projectRecovered = <T>(
            promise: Promise<T>,
            extract: (value: T) => Iterable<string>,
            label: string
          ): void => {
            void promise
              .then((value) => {
                const ids = [...extract(value)]
                if (ids.length > 0) {
                  this.projectVisibleStructuredAgentSessionTabs(ids)
                }
              })
              .catch((error: unknown) => {
                console.warn(`[agent-session] projecting ${label} restart chats failed`, error)
              })
          }
          projectRecovered(launch.taken, (rows) => rows.map((row) => row.sessionId), 'reserved')
          projectRecovered(
            launch.continued,
            (settled) =>
              new Set([
                ...settled.continued,
                ...(settled.answer?.resumed.flatMap((row) =>
                  row.outcome === 'resumed' ? [row.sessionId] : []
                ) ?? [])
              ]),
            'continued'
          )
        }
      },
      (error: unknown) => {
        launch.start(undefined, { retryable: true })
        throw error
      }
    )
  }

  /** Once per start, after restored terminal authority: tell coordinators about workers that
   *  stopped while Orca was down, or that this start did not continue. */
  reportWorkerStopsAcrossRestartOnce(): Promise<void> {
    return this.restartWorkerStops.reportOnce()
  }

  reportUnconfirmedWorkerStart(
    dispatchId: string,
    delivery?: UnconfirmedStartDelivery
  ): Promise<void> {
    return this.unconfirmedWorkerStarts.report(dispatchId, delivery)
  }

  protected holdLostWorkerForRestartResume(
    candidate: LegacyWorkerTerminalRecoveryPlan['candidates'][number]
  ): boolean {
    return this.terminalWorkerRestartResume.holdForReopen(candidate.dispatchId, () =>
      this.failLostRestartWorker(candidate.dispatchId)
    )
  }

  protected failLostRestartWorker(dispatchId: string): void {
    const dispatch = this.getExistingOrchestrationDb()?.getDispatchContextById(dispatchId)
    const incarnation = dispatch?.process_incarnation ?? ''
    const worker = {
      dispatchId,
      terminalHandle: dispatch?.assignee_handle ?? '',
      ptyId: incarnation.slice(0, Math.max(0, incarnation.lastIndexOf(':')))
    }
    // A failed close re-enters the sweep: its claim is spent, so the sweep's own retry owns it.
    if (!this.legacyWorkerRecoveryPersistence.reconcileMissing(worker, this.lostWorkerReport)) {
      void this.reconcileLegacyWorkerTerminals().catch(() => undefined)
    }
  }

  async reconcileLegacyWorkerTerminals(
    options: { connectionId?: string; materializeRenderer?: boolean } = {}
  ): Promise<LegacyWorkerTerminalRecoveryResult> {
    return this.legacyWorkerRecovery.reconcile(options)
  }

  stopLegacyWorkerTerminalRecovery(): Promise<void> {
    return this.legacyWorkerRecovery.stop()
  }

  protected updateLegacyWorkerTerminalRecoveryRetry(
    plan: LegacyWorkerTerminalRecoveryPlan,
    deferredDispatchIds: ReadonlySet<string>,
    options: { connectionId?: string; materializeRenderer?: boolean }
  ): void {
    this.legacyWorkerRecovery.updateRetry(plan, deferredDispatchIds, options)
  }

  async refreshRestoredOrchestrationAuthority(connectionId: string | null = null): Promise<void> {
    if (connectionId === null) {
      // Why: until restart leases are reconciled, a chat worker that died with the last run reads as unverifiable.
      await this.prepareStructuredAgentSessionStartupRestoration().catch((error: unknown) => {
        console.warn('[orchestration] chat worker restart reconcile failed', error)
      })
      if (!this.canRecoverPersistentLocalPtysFn()) {
        return
      }
    }
    const inventory = await this.refreshPtyWorktreeRecordsWithControllerInventory(
      [...(await this.getResolvedWorktreeMap()).values()],
      null,
      undefined,
      connectionId
    )
    if (!inventory) {
      throw new Error('terminal_liveness_unavailable')
    }
  }

  setLocalPtyProviderStartupAwaiter(awaiter: (() => Promise<void>) | null): void {
    this.restoredTerminals.setProviderStartupAwaiter(awaiter)
  }

  placeUnshownLiveTerminals(worktreeId?: string): Promise<LiveTerminalPlacement> {
    return this.restoredTerminals.place(worktreeId)
  }

  placeUnshownLiveTerminalsOf(worktreeSelector: string): Promise<void> {
    return this.restoredTerminals.placeOf(worktreeSelector)
  }

  shutdownReconnectFactsFor(
    session: WorkspaceSessionState,
    partition: ExecutionHostId
  ): ShutdownReconnectFacts {
    return readShutdownReconnectFacts(
      {
        store: this.store,
        getPty: (ptyId) => this.ptysById.get(ptyId),
        isPtyKnownExited: (ptyId) => this.isPtyKnownExited(ptyId)
      },
      session,
      partition
    )
  }

  private async refreshEveryWorkspaceInventory(): ReturnType<
    LiveTerminalPlacementPorts['refreshInventory']
  > {
    // Project-group folder workspaces are not in the worktree map; they resolve on their own.
    const workspaces = [
      ...(await this.getResolvedWorktreeMap()).values(),
      ...(this.store?.getFolderWorkspaces?.() ?? []).map((folder) =>
        this.folderWorkspaceToResolvedWorktree(folder)
      )
    ]
    const inventory = await this.refreshPtyWorktreeRecordsWithControllerInventory(
      workspaces,
      null,
      undefined,
      null
    )
    return inventory && { ...inventory, workspaceIds: new Set(workspaces.map(({ id }) => id)) }
  }
}

import { SSH_EXIT_UNCONFIRMED_REASON } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { advertisedUrlWatcher } from '../../../ports/advertised-url-watcher'
import { isReplacedIntentionalStop } from '../stop/terminal-intentional-stops'
import { mainPaneRecordFacts } from '../surface/main-pane-record-change'
import { endExitedLeaves, settleExitedDispatches } from './exited-pty-dispatches'
import { collectExitedSurfaces } from './exited-pty-surfaces'
import { exitedSplitPaneFacts } from './exited-split-pane-rule'
import type { PtyEnding, PtyEndingDeps } from './pty-ending-contract'
import { admitPtyExit, type ClaimedPtyExit, type PtyExit } from './pty-exit-admission'

export class PtyEndingPart implements PtyEnding {
  constructor(private readonly deps: PtyEndingDeps) {}

  /** The order is the behaviour, and nothing here may await: the caller reads the result in the same tick. */
  async endPty(
    ...[ptyId, exitCode, incarnationId, options]: Parameters<PtyEnding['endPty']>
  ): Promise<void> {
    const { records, screens, views, input, output, pruning, ptyHost, restoredPanes } = this.deps
    const { budgetCoverage } = this.deps
    const budgetExit = budgetCoverage.captureExit(ptyId, incarnationId)
    const admitted = admitPtyExit(this.deps, { ...options, ptyId, exitCode, incarnationId })
    if (!admitted) {
      return
    }
    this.settleLaunchAuthority(admitted)
    this.clearProgramStatus(admitted)
    this.leaveSuccessorPanes(admitted)
    budgetCoverage.noteExit(budgetExit, admitted.paneKeys, admitted.processDeathCertified)
    const exit = this.claimIntentionalStops(admitted)
    this.reconcileAgentStatus(exit)
    const retiredIncarnationId = this.nameIncarnation(exit)
    pruning.advancePtyLifecycleGeneration(ptyId)

    let retirement: Promise<void> | undefined
    try {
      const surfaces = collectExitedSurfaces(this.deps, exit)
      this.dropViewers(ptyId)
      output.recentPtyOutputs.release(ptyId, exit.pty, !exit.stopRequested && !exit.retainsPane)
      input.agentPromptLifecycles.forgetExplicitStatusFloor(ptyId)
      records.ptyGenerations.forget(ptyId)
      pruning.forgetProcess(ptyId)
      this.disbandLedAgentTeam(ptyId)
      retirement = this.dropLayouts(exit)
      this.stopMailInto(ptyId)
      views.releaseFit(ptyId)
      // Tells viewers too, so a dead pane cannot keep its mobile lock banner.
      views.terminalDrivers.clear(ptyId)
      views.remoteDesktopFloor.clearPty(ptyId)
      screens.headlessRetention.disposeOnExit(ptyId)
      screens.trustDialogStatus.forget(ptyId)
      this.recordEnd(exit)
      if (exit.retainsPane) {
        this.deps.tabs.touchMobileSessionSnapshotsForPty(ptyId, { immediate: true })
      } else {
        retirement = this.retirePane(exit, retiredIncarnationId, surfaces)
      }
    } finally {
      // Last, even after a fault: the stream's end cues clients to re-activate the pane, so the
      // retirement must precede it.
      ptyHost.ptyExitListeners.notify(ptyId)
    }

    settleExitedDispatches(this.deps, exit, endExitedLeaves(this.deps, exit))
    pruning.pruneDisconnectedPtyRecords()
    if (exit.pty && exit.endedOnItsOwn && exit.intentionalStops.length === 0) {
      restoredPanes.notePtyEndedOnItsOwn(exit.pty)
    }
    return retirement
  }

  private settleLaunchAuthority({ ptyId, isUnconfirmedSshExit }: PtyExit): void {
    const { orchestration, ptyHost } = this.deps
    if (!isUnconfirmedSshExit) {
      orchestration.retirePtyAgentLaunchAuthority(ptyId)
      return
    }
    const known = ptyHost.getPtyLivenessVerdict(ptyId)
    ptyHost.ptyLiveness.remember(ptyId, {
      status: 'unverifiable',
      reason: known?.status === 'unverifiable' ? known.reason : SSH_EXIT_UNCONFIRMED_REASON
    })
    orchestration.forgetRestoredAuthority(ptyId)
  }

  /** An unverifiable exit keeps the program's status until a certified exit or a prune. */
  private clearProgramStatus({ ptyId, processDeathCertified }: PtyExit): void {
    if (processDeathCertified) {
      this.deps.output.agentStatusPublisher.clearLiveFacet(ptyId)
      void this.deps.input.windowsAntigravityPromptFiles.discardForPty(ptyId)
    }
  }

  /** A pane that already runs another process is no longer this exit's to end. */
  private leaveSuccessorPanes({ ptyId, incarnationId, paneKeys }: PtyExit): void {
    const { ptyExitFacts } = this.deps.records
    for (const paneKey of paneKeys) {
      if (ptyExitFacts.paneHasSuccessorProcess(paneKey, ptyId, incarnationId)) {
        paneKeys.delete(paneKey)
      }
    }
  }

  private claimIntentionalStops(exit: PtyExit): ClaimedPtyExit {
    const { intentionalPtyStops } = this.deps.records
    const endedIncarnationId = exit.incarnationId ?? exit.pty?.incarnationId
    const intentionalStops = intentionalPtyStops.claimExit(exit.ptyId, endedIncarnationId)
    return {
      ...exit,
      endedIncarnationId,
      intentionalStops,
      retainsPane:
        intentionalStops.length > 0 || exit.isUnconfirmedSshExit || exit.hostLost === true
    }
  }

  private reconcileAgentStatus(exit: ClaimedPtyExit): void {
    const { ptyId, paneKeys, processDeathCertified, endedIncarnationId } = exit
    if (!processDeathCertified || paneKeys.size === 0) {
      return
    }
    const wakesLater = exit.intentionalStops.includes('reversible')
    this.deps.host.inputs.reconcileAgentStatusForEndedProcess?.(
      paneKeys,
      wakesLater ? { ptyId, incarnationId: endedIncarnationId ?? undefined } : undefined
    )
  }

  /** Read before the generation advances, which would number the process that ended as the next one. */
  private nameIncarnation({ ptyId, endedIncarnationId }: ClaimedPtyExit): string {
    const { host, records } = this.deps
    return endedIncarnationId ?? `runtime:${host.runtimeId}:${records.ptyGenerations.of(ptyId)}`
  }

  private dropViewers(ptyId: string): void {
    const { views, ptyHost } = this.deps
    advertisedUrlWatcher.unbindPty(ptyId)
    views.terminalSizes.phones.subscribers.delete(ptyId)
    views.terminalViewSubscribers.clearSubscribers(ptyId)
    ptyHost.mainDaemonAttachments.forget(ptyId)
    views.mobileDisplayModes.forget(ptyId)
    views.terminalSizes.events.forgetResizeListeners(ptyId)
    views.terminalSizes.records.rendererSizes.delete(ptyId)
  }

  /** A leader that exits without a close would otherwise keep its team for the runtime's lifetime. */
  private disbandLedAgentTeam(ptyId: string): void {
    const handle = this.deps.records.handleByPtyId.get(ptyId)
    if (handle) {
      this.deps.orchestration.claudeAgentTeams.removeTeamForLeaderHandle(handle)
    }
  }

  /** Saves the pending grid while the binding stands, since an exited pane can restart; a replacement discards it. */
  private dropLayouts(exit: ClaimedPtyExit): Promise<void> | undefined {
    const { ptyId, intentionalStops } = exit
    const { terminalSizes } = this.deps.views
    terminalSizes.records.layouts.delete(ptyId)
    const saved = isReplacedIntentionalStop(intentionalStops)
      ? undefined
      : terminalSizes.phoneFits.flushPane(ptyId)
    terminalSizes.dropLayouts(ptyId)
    terminalSizes.records.freshLayouts.clear(ptyId)
    terminalSizes.phones.cancelPendingChanges(ptyId)
    return saved
  }

  private stopMailInto(ptyId: string): void {
    const { mail, workers, input } = this.deps
    // Cold restore can reuse the id while an Enter is pending; that must not reach the replacement.
    mail.orchestrationMailboxNotifications.retirePty(ptyId)
    workers.clearDeferredWorkerAgentExit(ptyId)
    input.retireTerminalTurnStop(ptyId)
    this.repointMailboxes(ptyId)
  }

  /** Mailboxes that point at the ended terminal look for the one that now holds their handle or pane. */
  private repointMailboxes(ptyId: string): void {
    const { records, mail, orchestration } = this.deps
    const { mailPointerRepointScheduler } = mail
    for (const { tabId, leafId } of records.getLeavesForPty(ptyId)) {
      const handle = records.handleByLeafKey.get(records.getLeafKey(tabId, leafId))
      if (handle) {
        mailPointerRepointScheduler.schedule(handle)
      }
      const boundRuns = orchestration.openedDb?.runs.runsBoundToPane(`${tabId}:${leafId}`) ?? []
      for (const run of boundRuns) {
        mailPointerRepointScheduler.schedule(`run:${run.id}`)
      }
    }
  }

  private recordEnd(exit: ClaimedPtyExit): void {
    const { ptyId, pty } = exit
    const { ptyHost } = this.deps
    const firstCertified =
      exit.processDeathCertified && ptyHost.getPtyLivenessVerdict(ptyId)?.status !== 'exited'
    if (exit.processDeathCertified) {
      // The verdict outlives the record, so a late graph cannot bring the terminal back.
      ptyHost.ptyLiveness.remember(ptyId, {
        status: 'exited',
        incarnationId: exit.incarnationId ?? exit.candidateIncarnationId ?? undefined,
        cause: exit.cause
      })
    }
    if (pty) {
      this.markRecordEnded(pty, exit, firstCertified)
    }
  }

  private markRecordEnded(
    pty: NonNullable<PtyExit['pty']>,
    { ptyId, exitCode, cause, intentionalStops }: ClaimedPtyExit,
    firstCertified: boolean
  ): void {
    const { mainSurfaces, records, tabs, input, pruning } = this.deps
    // Without prior facts main's panes recompose even when the record was already disconnected.
    const prior = firstCertified ? undefined : mainPaneRecordFacts(pty)
    records.terminalIdentity.setPtyConnected(pty, false)
    pty.runtimeSessionOwned = false
    tabs.pairedRendererTerminals.setOwned(pty.ptyId, false)
    pty.disconnectedAt = Date.now()
    pty.lastExitCode = exitCode
    pty.lastExitCause = cause
    pty.lastExitUnasked = records.ptyExitFacts.stoppedUnasked(intentionalStops, pty)
    // The status stays for display only: a same-id replacement must be seen idle before mail reaches it.
    pty.lastAgentStatusObservedLive = false
    input.resolvePtyExitWaiters(pty, ptyId)
    pruning.pruneDisconnectedPtyTranscript(pty)
    mainSurfaces.terminalRecordChanged(prior, pty)
  }

  /** Retired before the listeners hear of the exit, so a paired client never saves a ghost tab. */
  private retirePane(
    exit: ClaimedPtyExit,
    incarnationId: string,
    surfaces: ReturnType<typeof collectExitedSurfaces>
  ): Promise<void> | undefined {
    const { ptyId, pty, exitCode, closedPane } = exit
    const { records, tabClose } = this.deps
    try {
      return tabClose.terminalSurfaceRetirements.retireForPty(
        ptyId,
        incarnationId,
        surfaces,
        // Main, not the window, decides whether an exited split pane closes.
        exitedSplitPaneFacts(records.terminalRunFacts, pty, ptyId, exitCode, exit),
        closedPane ?? undefined
      )
    } catch (error) {
      console.error('[runtime] failed to publish terminal retirement:', error)
      return undefined
    }
  }
}

import { isSshOwnedPtyId } from '../../session-lifecycle/projection/runtime-owned-pty-id'
import { mainPaneRecordFacts, noteMainPaneRecordChange } from '../surface/main-pane-record-change'
import { RuntimeTerminalWorkerModelWait } from './terminal-worker-model-wait'

import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'

import {
  type TerminalExitCause,
  OPERATOR_CLOSE_EXIT_CAUSE,
  isUnobservedTerminalExit,
  resolveUnreportedExitCause
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { SSH_EXIT_UNCONFIRMED_REASON } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { RetiredTerminalSurface } from '../surface/mobile-session-terminal-retirement'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { advertisedUrlWatcher } from '../../../ports/advertised-url-watcher'

import { isReplacedIntentionalStop } from '../stop/terminal-intentional-stops'
import { exitedSplitPaneFacts } from './exited-split-pane-rule'

import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { isOwnerPty } from '../records/pty-audience'
import { forgetAgyTerminalAuthority } from '../../../antigravity/agy-terminal-authority'

export abstract class OrcaRuntimeWithOnPtyExit extends RuntimeTerminalWorkerModelWait {
  protected abstract pruneDisconnectedPtyRecords(): void

  protected abstract pruneDisconnectedPtyTranscript(pty: RuntimePtyWorktreeRecord): void

  protected abstract resolvePtyExitWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void

  protected abstract cancelPendingDriverMutations(ptyId: string): void

  protected abstract flushRetainedPaneGrid(ptyId: string): Promise<void> | undefined
  protected abstract dropLayoutQueue(ptyId: string): void

  protected abstract rememberPtyLivenessVerdict(ptyId: string, verdict: PtyLivenessVerdict): void

  /** Its process ended on its own: no close, kill, sleep or restart, nor a lost host or replayed exit. */
  protected notePtyEndedOnItsOwn(_pty: RuntimePtyWorktreeRecord): void {}

  async onPtyExit(
    ptyId: string,
    exitCode: number,
    exitIncarnationId?: PtyIncarnationId,
    options: {
      hostExitConfirmed?: boolean
      cause?: TerminalExitCause
      /** Physical provider exit differs from hostExitConfirmed: node-pty can report a real exit as -1, indistinguishable numerically from failed stops. */
      providerExitObserved?: boolean
      /** A window's view of the pane was showing when it ended. */
      viewShown?: boolean
      /** Its host went away (a WSL bridge pane's distro stopped): keep the pane to cold-restore, as after a daemon crash. */
      hostLost?: boolean
      /** Its pane is starting again in place because the host no longer had its process (a daemon crash). */
      paneRespawning?: boolean
    } = {}
  ): Promise<void> {
    const pty = this.ptysById.get(ptyId)
    const pending = this.pendingPtyRegistrationIncarnations.get(ptyId)
    const candidateIncarnation = pending ? pending.incarnationId : pty?.incarnationId
    if (exitIncarnationId && candidateIncarnation && exitIncarnationId !== candidateIncarnation) {
      return
    }
    pending?.exitedIncarnations.add(exitIncarnationId ?? candidateIncarnation ?? null)
    // A stop's cleanup can report the exit again, after its stop request is spent.
    const priorExit = this.getPtyLivenessVerdict(ptyId)
    this.invalidatePtyControllerInventoryForLifecycle(ptyId, pty?.connectionId)
    // A bare exit code is not enough to establish why a process ended: older
    // daemons and SSH relays can report 0 for crashes and wrapper exits.
    const observedCause = options.cause ?? resolveUnreportedExitCause(exitCode)
    const stopNeverConfirmed = isUnobservedTerminalExit(observedCause)
    const stopRequested = this.stopRequestedPtyIds.has(ptyId)
    const exitCause: TerminalExitCause =
      stopRequested && !stopNeverConfirmed ? OPERATOR_CLOSE_EXIT_CAUSE : observedCause
    this.stopRequestedPtyIds.delete(ptyId)
    const exitView = { ...options, stopRequested, cause: exitCause }
    // Read before the transcript prune below empties it: a worker gone without reporting is told with it.
    const lastOutput = this.readPtyLastOutput(ptyId)
    const preservesAbnormalSshSurface =
      isSshOwnedPtyId(ptyId) &&
      pty?.connectionId != null &&
      exitCode < 0 &&
      options.hostExitConfirmed !== true
    forgetAgyTerminalAuthority(ptyId)
    // Why: collect before retirePtyAgentLaunchAuthority, which deletes the restored-authority
    // receipt a receipt-only pane's key comes from.
    const exitPaneKeys = this.collectAgentStatusPaneKeysForPty(ptyId)
    const closedPane = this.closedPaneOfExit(pty, exitIncarnationId)
    if (closedPane) {
      exitPaneKeys.add(closedPane.paneKey)
    }
    if (preservesAbnormalSshSurface) {
      const prior = this.ptyLivenessVerdictByPtyId.get(ptyId)?.verdict
      this.rememberPtyLivenessVerdict(ptyId, {
        status: 'unverifiable',
        reason: prior?.status === 'unverifiable' ? prior.reason : SSH_EXIT_UNCONFIRMED_REASON
      })
      this.restoredOrchestrationAuthorityByPtyId.delete(ptyId)
    } else {
      this.retirePtyAgentLaunchAuthority(ptyId)
    }
    const processDeathCertified =
      exitCode >= 0 || options.hostExitConfirmed === true || options.providerExitObserved === true
    const endedOnItsOwn =
      processDeathCertified &&
      !stopRequested &&
      options.hostLost !== true &&
      !(
        priorExit?.status === 'exited' &&
        priorExit.incarnationId === (pty?.incarnationId ?? undefined)
      )
    if (processDeathCertified) {
      // An unverifiable exit keeps the facet tracked until a certified exit or prune.
      this.clearLiveProgramStatusFacet(ptyId)
      void this.windowsAntigravityPromptFiles.discardForPty(ptyId)
    }
    for (const paneKey of exitPaneKeys) {
      if (this.paneHasSuccessorProcess(paneKey, ptyId, exitIncarnationId)) {
        exitPaneKeys.delete(paneKey)
      }
    }
    const exitIncarnation = exitIncarnationId ?? pty?.incarnationId
    const intentionalStops = this.intentionalPtyStops.claimExit(ptyId, exitIncarnation)
    if (processDeathCertified && exitPaneKeys.size > 0) {
      this.reconcileAgentStatusForEndedProcessFn?.(
        exitPaneKeys,
        intentionalStops.includes('reversible')
          ? { ptyId, incarnationId: exitIncarnation ?? undefined }
          : undefined
      )
    }
    const incarnationId =
      exitIncarnationId ??
      pty?.incarnationId ??
      `runtime:${this.runtimeId}:${this.getPtyLifecycleGeneration(ptyId)}`
    this.advancePtyLifecycleGeneration(ptyId)
    let retirement: Promise<void> | undefined
    // Why all kinds: a sleep keeps its wake hint, and a restart's replacement takes the pane.
    const retainsPane =
      intentionalStops.length > 0 || preservesAbnormalSshSurface || options.hostLost === true
    try {
      const exactSurfaceByKey = new Map<
        string,
        Pick<RetiredTerminalSurface, 'worktreeId' | 'parentTabId' | 'leafId'>
      >()
      const addExactSurface = (worktreeId: string, parentTabId: string, leafId: string): void => {
        exactSurfaceByKey.set(`${worktreeId}\0${parentTabId}\0${leafId}`, {
          worktreeId,
          parentTabId,
          leafId
        })
      }
      for (const [worktreeId, snapshot] of this.mobileSessionTabsByWorktree) {
        for (const tab of snapshot.tabs) {
          if (
            tab.type === 'terminal' &&
            (tab.ptyId === ptyId || tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId] === ptyId)
          ) {
            addExactSurface(worktreeId, tab.parentTabId, tab.leafId)
          }
        }
      }
      for (const leaf of this.getLeavesForPty(ptyId)) {
        addExactSurface(leaf.worktreeId, leaf.tabId, leaf.leafId)
      }
      const recorded = closedPane ?? this.paneOfPty(pty)
      const parsedPaneKey = parsePaneKey(recorded.paneKey ?? '')
      if (pty && recorded.tabId && parsedPaneKey) {
        // The tab list its pane is in: a teammate's own workspace for theirs.
        addExactSurface(pty.worktreeId, recorded.tabId, parsedPaneKey.leafId)
      }
      advertisedUrlWatcher.unbindPty(ptyId)
      this.mobileSubscribers.delete(ptyId)
      this.terminalViewSubscribers.clearSubscribers(ptyId)
      this.mainDaemonAttachments.forget(ptyId)
      this.mobileDisplayModes.delete(ptyId)
      this.mobileDisplayModeChoices.delete(ptyId)
      this.resizeListeners.delete(ptyId)
      this.lastRendererSizes.delete(ptyId)
      this.releaseRecentPtyOutput(ptyId, pty)
      this.launchComposerReadyByPtyId.delete(ptyId)
      this.setupCompletionTokenByPtyId.delete(ptyId)
      this.clearWaitBlockedCheckState(ptyId)
      this.ptyOutputSequenceById.delete(ptyId)
      this.providerSequenceInitializedPtys.delete(ptyId)
      this.providerSequenceOffsetByPtyId.delete(ptyId)
      this.providerSequenceEndpointLossesByPtyId.delete(ptyId)
      this.reattachedProviderSequenceByPtyId.delete(ptyId)
      this.providerSnapshotPreferredPtys.delete(ptyId)
      this.providerModeTrackersByPtyId.delete(ptyId)
      this.providerModeSnapshotScansByPtyId.delete(ptyId)
      this.providerBufferAcquisitionsByPtyId.delete(ptyId)
      this.forgetProviderVisibleState(ptyId)
      this.agentPromptExplicitStatusFloorByPtyId.delete(ptyId)
      this.ptyLifecycleGenerationById.delete(ptyId)
      this.agentStatusOscProcessorsByPtyId.delete(ptyId)
      this.liveProgramStatusFacetPtyIds.delete(ptyId)
      this.terminalSpawnCommandsByPtyId.delete(ptyId)
      this.disposePtyTitleTracker(ptyId)
      this.oscTitleScanTailByPtyId.delete(ptyId)
      this.clearPtyEscapeTail(ptyId)
      this.osc7ScanTailByPtyId.delete(ptyId)
      this.terminalCwdByPtyId.delete(ptyId)
      this.terminalFileUriHostnameByPtyId.delete(ptyId)
      this.wslDistroByPtyId.delete(ptyId)
      // Natural exits must release Claude leader teams too; explicit-close-only cleanup leaked teams for the runtime lifetime.
      const exitedTeamLeaderHandle = this.handleByPtyId.get(ptyId)
      if (exitedTeamLeaderHandle) {
        this.claudeAgentTeams.removeTeamForLeaderHandle(exitedTeamLeaderHandle)
      }
      this.layouts.delete(ptyId)
      // Capture the sleeping pane's binding before cleanup. Replacements must discard the pending grid.
      if (retainsPane && !isReplacedIntentionalStop(intentionalStops)) {
        retirement = this.flushRetainedPaneGrid(ptyId)
      }
      this.dropLayoutQueue(ptyId)
      this.freshSubscribeGuard.clear(ptyId)
      this.cancelPendingDriverMutations(ptyId)
      // Cold restore can reuse ids during delayed Enter; revoke it before it injects into a replacement.
      this.orchestrationMailboxNotifications.retirePty(ptyId)
      this.clearDeferredWorkerAgentExit(ptyId)
      this.retireTerminalTurnStop(ptyId)
      // Repoint retained handle/pane mailbox pointers away from the retired session.
      for (const leaf of this.getLeavesForPty(ptyId)) {
        const mailboxHandle = this.handleByLeafKey.get(this.getLeafKey(leaf.tabId, leaf.leafId))
        if (mailboxHandle) {
          this.mailPointerRepointScheduler.schedule(mailboxHandle)
        }
        for (const boundRun of this._orchestrationDb?.runsBoundToPane?.(
          `${leaf.tabId}:${leaf.leafId}`
        ) ?? []) {
          this.mailPointerRepointScheduler.schedule(`run:${boundRun.id}`)
        }
      }

      if (this.terminalFitOverrides.delete(ptyId)) {
        if (isOwnerPty(ptyId, pty)) {
          this.notifier?.terminalFitOverrideChanged(ptyId, 'desktop-fit', 0, 0)
        }
        this.notifyFitOverrideListeners(ptyId, 'desktop-fit', 0, 0)
      }
      // Clear and notify driver state so dead panes cannot retain mobile lock banners.
      this.terminalDrivers.clear(ptyId)
      this.remoteDesktopFloor.clearPty(ptyId)
      this.disposeHeadlessTerminalOnExit(ptyId)
      this.trustDialogStatus.forget(ptyId)
      const newlyExited =
        processDeathCertified &&
        this.ptyLivenessVerdictByPtyId.get(ptyId)?.verdict.status !== 'exited'
      if (processDeathCertified) {
        // The bounded verdict register also fences late graphs after the PTY record was pruned.
        this.rememberPtyLivenessVerdict(ptyId, {
          status: 'exited',
          incarnationId: exitIncarnationId ?? candidateIncarnation ?? undefined,
          cause: exitCause
        })
      }
      if (pty) {
        // The first certified exit re-composes main's panes even when the record was already disconnected.
        const prior = newlyExited ? undefined : mainPaneRecordFacts(pty)
        this.terminalIdentity.setPtyConnected(pty, false)
        pty.runtimeSessionOwned = false
        this.setPairedRendererSessionOwnership(pty.ptyId, false)
        pty.disconnectedAt = Date.now()
        pty.lastExitCode = exitCode
        pty.lastExitCause = exitCause
        pty.lastExitUnasked = this.stoppedUnasked(intentionalStops, pty)
        // Same-id replacements must earn live idle evidence before delivery; retain status only for display.
        pty.lastAgentStatusObservedLive = false
        this.resolvePtyExitWaiters(pty, ptyId)
        this.pruneDisconnectedPtyTranscript(pty)
        noteMainPaneRecordChange(this, prior, pty)
      }
      if (retainsPane) {
        // Why: relay loss is recoverable; keep the HUB-owned pane addressable through the bounded reconnect grace.
        this.touchMobileSessionSnapshotsForPty(ptyId, { immediate: true })
      } else {
        // Why: permanent process exit is absence, not a starting/sleeping tab.
        // Retire before publishing so paired clients never persist a ghost.
        try {
          retirement = this.terminalSurfaceRetirements.retireForPty(
            ptyId,
            incarnationId,
            [...exactSurfaceByKey.values()],
            // Main decides an exited split pane's close.
            exitedSplitPaneFacts(this.terminalRunFacts, pty, ptyId, exitCode, exitView),
            closedPane ?? undefined
          )
        } catch (error) {
          console.error('[runtime] failed to publish terminal retirement:', error)
        }
      }
    } finally {
      // Why last: a stream end cues clients to re-activate the pane it ended, so the retirement
      // must precede it; a cleanup fault must still end the stream.
      this.notifyPtyExitListeners(ptyId)
    }

    const exitedSurfaces: { handle: string; paneKey: string | null }[] = []
    for (const leaf of this.getLeavesForPty(ptyId)) {
      this.detachedPreAllocatedLeaves.delete(ptyId)
      this.terminalIdentity.updateLeafConnected(leaf, false)
      leaf.writable = false
      leaf.lastExitCode = exitCode
      leaf.lastExitCause = exitCause
      leaf.lastAgentStatusObservedLive = false
      const leafHandle = this.handleByLeafKey.get(this.getLeafKey(leaf.tabId, leaf.leafId))
      if (leafHandle) {
        exitedSurfaces.push({ handle: leafHandle, paneKey: `${leaf.tabId}:${leaf.leafId}` })
      }
    }
    // Tab close can remove graph leaves before exit; settle dispatches through surviving PTY handle/pane identity too (STA-4603).
    const handle = this.handleByPtyId.get(ptyId)
    if (handle && !exitedSurfaces.some((surface) => surface.handle === handle)) {
      exitedSurfaces.push({ handle, paneKey: closedPane?.paneKey ?? this.paneOfPty(pty).paneKey })
    }
    const isLocalPty = pty?.connectionId == null
    const cause = this.workerExitCause(pty, intentionalStops, exitCause, observedCause, exitCode)
    for (const surface of preservesAbnormalSshSurface ? [] : exitedSurfaces) {
      this.failActiveDispatchOnExit(surface.handle, surface.paneKey, cause, lastOutput, {
        paneRespawning: options.paneRespawning === true && isLocalPty,
        replacedWithResume: intentionalStops.includes('replaced-resume') && isLocalPty,
        processDeathCertified,
        paneKept: retainsPane || options.paneRespawning === true,
        exited: { ptyId, incarnationId: exitIncarnation }
      })
    }
    if (!retainsPane && !options.paneRespawning) {
      this.retireExitedCoordinatorRuns(
        new Set([...exitPaneKeys, ...exitedSurfaces.map((s) => s.paneKey)]),
        ptyId,
        exitIncarnationId
      )
    }
    this.pruneDisconnectedPtyRecords()
    if (pty && endedOnItsOwn && intentionalStops.length === 0) {
      this.notePtyEndedOnItsOwn(pty)
    }
    return retirement
  }
}

import { isSshOwnedPtyId } from '../../session-lifecycle/projection/runtime-owned-pty-id'
import { mainPaneRecordFacts, noteMainPaneRecordChange } from '../surface/main-pane-record-change'
import * as ptyBudget from './pty-budget-coverage'
import type { RuntimeOrcadMigrationImport } from '../../hosts/migration/runtime-orcad-migration-import'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { TerminalExitCause } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  OPERATOR_CLOSE_EXIT_CAUSE,
  isUnobservedTerminalExit,
  resolveUnreportedExitCause
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { SSH_EXIT_UNCONFIRMED_REASON } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { RetiredTerminalSurface } from '../surface/mobile-session-terminal-retirement'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { advertisedUrlWatcher } from '../../../ports/advertised-url-watcher'
import { isReplacedIntentionalStop } from '../stop/terminal-intentional-stops'
import { exitedSplitPaneFacts } from './exited-split-pane-rule'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { isOwnerPty } from '../records/pty-audience'
import { forgetAgyTerminalAuthority } from '../../../antigravity/agy-terminal-authority'

export abstract class OrcaRuntimeWithOnPtyExit extends ptyBudget.RuntimePtyBudgetCoverage {
  protected abstract pruneDisconnectedPtyRecords(): void

  protected abstract pruneDisconnectedPtyTranscript(pty: RuntimePtyWorktreeRecord): void

  protected abstract resolvePtyExitWaiters(pty: RuntimePtyWorktreeRecord, ptyId: string): void

  /** Its process ended on its own: no close, kill, sleep or restart, nor a lost host or replayed exit. */
  protected abstract notePtyEndedOnItsOwn(pty: RuntimePtyWorktreeRecord): void

  protected abstract readonly orcadMigration: RuntimeOrcadMigrationImport

  /** Ends the terminal; the later steps run in the same tick, before the returned promise settles. */
  onPtyExit(...args: Parameters<typeof this.endPty>): ReturnType<typeof this.endPty> {
    const activity = this.sidebarFacts?.workspaceActivity
    // Read first: the exit may prune the PTY's record.
    const shownIn = activity?.workspacesOfPty(args[0])
    const worktreeId = this.ptysById.get(args[0])?.worktreeId
    const ended = this.endPty(...args)
    if (worktreeId) {
      this.orcadMigration.installDeferredShellHistory(worktreeId)
    }
    activity?.refreshWorkspaces(shownIn ?? [])
    return ended
  }

  private async endPty(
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
    const facts = this.ptyExitFacts
    const pty = this.ptysById.get(ptyId)
    const budgetPty = this.captureBotBudgetTerminalExit(pty, ptyId, exitIncarnationId)
    const pending = this.ptyRegistrationClaims.get(ptyId)
    const candidateIncarnation = pending ? pending.incarnationId : pty?.incarnationId
    if (exitIncarnationId && candidateIncarnation && exitIncarnationId !== candidateIncarnation) {
      return
    }
    pending?.exitedIncarnations.add(exitIncarnationId ?? candidateIncarnation ?? null)
    // A stop's cleanup can report the exit again, after its stop request is spent.
    const priorExit = this.getPtyLivenessVerdict(ptyId)
    this.invalidatePtyControllerInventoryForLifecycle(ptyId, pty?.connectionId)
    // Older hosts can report 0 for wrapper exits, so a bare exit code cannot prove cause.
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
    const closedPane = facts.closedPane(pty, exitIncarnationId)
    if (closedPane) {
      exitPaneKeys.add(closedPane.paneKey)
    }
    if (preservesAbnormalSshSurface) {
      const prior = this.getPtyLivenessVerdict(ptyId)
      this.ptyLiveness.remember(ptyId, {
        status: 'unverifiable',
        reason: prior?.status === 'unverifiable' ? prior.reason : SSH_EXIT_UNCONFIRMED_REASON
      })
      this.restoredOrchestrationAuthorityByPtyId.delete(ptyId)
    } else {
      this.retirePtyAgentLaunchAuthority(ptyId)
    }
    const processDeathCertified =
      exitCode >= 0 || options.hostExitConfirmed === true || options.providerExitObserved === true
    const alreadyExited =
      priorExit?.status === 'exited' &&
      priorExit.incarnationId === (pty?.incarnationId ?? undefined)
    const endedOnItsOwn =
      processDeathCertified && !stopRequested && options.hostLost !== true && !alreadyExited
    if (processDeathCertified) {
      // An unverifiable exit keeps the facet tracked until a certified exit or prune.
      this.agentStatusPublisher.clearLiveFacet(ptyId)
      void this.windowsAntigravityPromptFiles.discardForPty(ptyId)
    }
    for (const paneKey of exitPaneKeys) {
      if (facts.paneHasSuccessorProcess(paneKey, ptyId, exitIncarnationId)) {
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
      `runtime:${this.runtimeId}:${this.ptyGenerations.of(ptyId)}`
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
      this.terminalSizes.phones.subscribers.delete(ptyId)
      this.terminalViewSubscribers.clearSubscribers(ptyId)
      this.mainDaemonAttachments.forget(ptyId)
      this.mobileDisplayModes.forget(ptyId)
      this.terminalSizes.events.forgetResizeListeners(ptyId)
      this.terminalSizes.records.rendererSizes.delete(ptyId)
      this.recentPtyOutputs.release(ptyId, pty)
      this.launchComposerReadyByPtyId.delete(ptyId)
      this.setupCompletionTokenByPtyId.delete(ptyId)
      this.waitBlockedChecks.forget(ptyId)
      this.outputSequences.forget(ptyId)
      this.providerSnapshotPreferredPtys.delete(ptyId)
      this.providerModeTrackersByPtyId.delete(ptyId)
      this.providerBuffers.forget(ptyId)
      this.forgetProviderVisibleState(ptyId)
      this.agentPromptLifecycles.forgetExplicitStatusFloor(ptyId)
      this.ptyGenerations.forget(ptyId)
      this.agentStatusOscProcessorsByPtyId.delete(ptyId)
      this.agentStatusPublisher.forgetLiveFacet(ptyId)
      this.terminalSpawnCommandsByPtyId.delete(ptyId)
      this.disposePtyTitleTracker(ptyId)
      this.oscTitleScanTailByPtyId.delete(ptyId)
      this.escapeTails.clear(ptyId)
      this.terminalCwds.forget(ptyId)
      this.wslDistroByPtyId.delete(ptyId)
      // Natural exits must release Claude leader teams too; explicit-close-only cleanup leaked teams for the runtime lifetime.
      const exitedTeamLeaderHandle = this.handleByPtyId.get(ptyId)
      if (exitedTeamLeaderHandle) {
        this.claudeAgentTeams.removeTeamForLeaderHandle(exitedTeamLeaderHandle)
      }
      this.terminalSizes.records.layouts.delete(ptyId)
      // Capture the sleeping pane's binding before cleanup. Replacements must discard the pending grid.
      if (retainsPane && !isReplacedIntentionalStop(intentionalStops)) {
        retirement = this.terminalSizes.phoneFits.flushPane(ptyId)
      }
      this.terminalSizes.dropLayouts(ptyId)
      this.terminalSizes.records.freshLayouts.clear(ptyId)
      this.terminalSizes.phones.cancelPendingChanges(ptyId)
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

      if (this.terminalSizes.records.fitOverrides.delete(ptyId)) {
        if (isOwnerPty(ptyId, pty)) {
          this.notifier?.terminalFitOverrideChanged(ptyId, 'desktop-fit', 0, 0)
        }
        this.terminalSizes.events.notifyFit(ptyId, 'desktop-fit', 0, 0)
      }
      // Clear and notify driver state so dead panes cannot retain mobile lock banners.
      this.terminalDrivers.clear(ptyId)
      this.remoteDesktopFloor.clearPty(ptyId)
      this.headlessRetention.disposeOnExit(ptyId)
      this.trustDialogStatus.forget(ptyId)
      const newlyExited =
        processDeathCertified && this.getPtyLivenessVerdict(ptyId)?.status !== 'exited'
      if (processDeathCertified) {
        // The bounded verdict register also fences late graphs after the PTY record was pruned.
        this.ptyLiveness.remember(ptyId, {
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
        this.pairedRendererTerminals.setOwned(pty.ptyId, false)
        pty.disconnectedAt = Date.now()
        pty.lastExitCode = exitCode
        pty.lastExitCause = exitCause
        pty.lastExitUnasked = facts.stoppedUnasked(intentionalStops, pty)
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
      this.ptyExitListeners.notify(ptyId)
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
    const cause = facts.workerExitCause(pty, intentionalStops, exitCause, observedCause, exitCode)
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
      this.coordinatorPanes.retireExited(
        new Set([...exitPaneKeys, ...exitedSurfaces.map((s) => s.paneKey)]),
        ptyId,
        exitIncarnationId
      )
    }
    this.pruneDisconnectedPtyRecords()
    if (pty && endedOnItsOwn && intentionalStops.length === 0) {
      this.notePtyEndedOnItsOwn(pty)
    }
    // The ledger write retries on its own; a stop or pane restart must not wait for it.
    void this.noteBotBudgetTerminalExit(budgetPty, exitPaneKeys, processDeathCertified)
    return retirement
  }
}

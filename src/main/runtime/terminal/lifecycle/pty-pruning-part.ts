import type { ReplacedProcessOutput } from '../output/pty-output-sequences'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { PtyPruning, PtyPruningDeps } from './pty-pruning-contract'
import {
  clearObservedLeafState,
  clearObservedPtyState,
  releasePtyTranscript
} from './pty-record-resets'

const DISCONNECTED_PTY_RECORD_MAX = 128

export class PtyPruningPart implements PtyPruning {
  constructor(private readonly deps: PtyPruningDeps) {}

  advancePtyLifecycleGeneration(ptyId: string): void {
    const { records, screens, input, ptyHost, recovery, output } = this.deps
    records.ptyGenerations.advance(ptyId)
    screens.providerBuffers.dropModeScan(ptyId)
    records.ptyGenerations.abortEnded(ptyId)
    input.agentPromptCorrelation.clearForPty(ptyId)
    // A stop belongs to one process; it must not label the one that replaces it.
    ptyHost.forgetPtyStopRequest(ptyId)
    input.agentPromptLifecycles.startGeneration(ptyId)
    recovery.legacyWorkerRecovery.deleteRecoveredPty(ptyId)
    // A respawn under the same session id needs its own main attach.
    ptyHost.mainDaemonAttachments.forget(ptyId)
    const pty = records.ptysById.get(ptyId)
    if (pty) {
      pty.outputObservedSince = null
      // Foreground reads judged the previous process.
      pty.screenIdleRefusals = 0
      pty.screenIdleUnnamed = false
    }
    // A respawn must neither reuse the old process's frame nor join its in-flight read.
    screens.providerBuffers.dropAcquisitions(ptyId)
    screens.forgetProviderVisibleState(ptyId)
    // A phone that saw the previous process gets a fresh snapshot, never a resume across the respawn.
    output.resetPublishedCoverage(ptyId)
  }

  replaceProviderProcess(
    ptyId: string,
    { replacesExisting, postSpawnSequence }: ReplacedProcessOutput
  ): void {
    const { host, records, screens, output, ptyHost } = this.deps
    this.advancePtyLifecycleGeneration(ptyId)
    // The new process counts output from zero, so the old screen model cannot speak for it.
    if (replacesExisting) {
      screens.headlessRetention.dispose(ptyId)
    }
    output.forgetModeTracker(ptyId)
    ptyHost.forgetWslDistro(ptyId)
    records.terminalCwds.forgetReported(ptyId)
    const pty = records.ptysById.get(ptyId)
    if (pty) {
      records.terminalIdentity.setPtyWslDistro(pty, null)
    }
    if (!replacesExisting) {
      this.resetStateLeftByExitedProcess(ptyId)
    } else if (postSpawnSequence === 0) {
      // The replaced process's live facet says nothing about its successor.
      output.agentStatusPublisher.clearLiveFacet(ptyId)
      this.forgetObservedState(ptyId)
      host.inputs.reconcileAgentStatusForEndedProcess?.(
        records.collectAgentStatusPaneKeysForPty(ptyId)
      )
    }
  }

  resetStateLeftByExitedProcess(ptyId: string): void {
    const { output, ptyHost } = this.deps
    const hasNewOutput = output.outputSequences.has(ptyId)
    if (!hasNewOutput && ptyHost.getPtyLivenessVerdict(ptyId)?.status === 'exited') {
      this.forgetObservedState(ptyId)
    }
  }

  pruneDisconnectedPtyTranscript(pty: RuntimePtyWorktreeRecord): void {
    if (!pty.connected) {
      releasePtyTranscript(pty)
    }
  }

  pruneDisconnectedPtyRecords(): void {
    const { records } = this.deps
    let retained = [...records.ptysById.values()].filter(
      (pty) => !pty.connected && !records.leafExistsForPty(pty.ptyId)
    )
    if (retained.length > DISCONNECTED_PTY_RECORD_MAX) {
      // An open slept pane's handle still names its stopped process; that archive goes with the pane.
      const sleptPtyIds = records.terminalIdentity.getSleptPtyIds()
      retained = retained.filter((pty) => !sleptPtyIds.has(pty.ptyId))
    }
    retained.sort((a, b) => (a.disconnectedAt ?? 0) - (b.disconnectedAt ?? 0))
    const staleCount = Math.max(0, retained.length - DISCONNECTED_PTY_RECORD_MAX)
    for (const stale of retained.slice(0, staleCount)) {
      this.dropDisconnectedPtyRecord(stale.ptyId)
    }
  }

  forgetProcess(ptyId: string): void {
    const { records, screens, input, ptyHost, output, startupPrompts, workers, ingestion } =
      this.deps
    startupPrompts.forgetLaunchComposer(ptyId)
    workers.forgetSetupCompletion(ptyId)
    input.waitBlockedChecks.forget(ptyId)
    output.outputSequences.forget(ptyId)
    screens.forgetSnapshotPreference(ptyId)
    output.forgetModeTracker(ptyId)
    screens.providerBuffers.forget(ptyId)
    screens.forgetProviderVisibleState(ptyId)
    output.agentStatusPublisher.forgetLiveFacet(ptyId)
    records.forgetSpawnCommand(ptyId)
    ingestion.disposePtyTitleTracker(ptyId)
    output.forgetScanState(ptyId)
    records.terminalCwds.forget(ptyId)
    ptyHost.forgetWslDistro(ptyId)
  }

  /** A pruned PTY may never have reported an exit, so this also does what its exit would have. */
  private dropDisconnectedPtyRecord(ptyId: string): void {
    const { records, ptyHost, screens, input, output, tabs, mail, usageLimits } = this.deps
    // A lost remote host proves nothing: its process may still run and return.
    const processDeathCertified =
      records.ptysById.get(ptyId)?.connectionId === null ||
      ptyHost.getPtyLivenessVerdict(ptyId)?.status === 'exited'
    if (processDeathCertified) {
      this.settleEndedAgentStatus(ptyId)
    }
    this.advancePtyLifecycleGeneration(ptyId)
    usageLimits.antigravityPaneMoves.forget(ptyId)
    tabs.pairedRendererTerminals.setOwned(ptyId, false)
    records.terminalIdentity.removePty(ptyId)
    ptyHost.ptyController?.forgetRendererSerializer?.(ptyId)
    records.providerTerminalHandles.forgetReplacementFence(ptyId)
    output.recentPtyOutputs.forget(ptyId)
    screens.trustDialogStatus.forget(ptyId)
    records.terminalRunFacts.delete(ptyId)
    this.forgetProcess(ptyId)
    records.terminalHandleRetirement.retireIncarnation(ptyId)
    records.terminalWaiters.rejectPty(ptyId, 'terminal_handle_stale')
    mail.orchestrationMailboxNotifications.forgetReleasedPointerPty(ptyId)
    input.retireTerminalTurnStop(ptyId)
    this.releaseHandle(ptyId)
    if (processDeathCertified) {
      input.agentPromptLifecycles.forgetExplicitStatusFloor(ptyId)
      records.ptyGenerations.forget(ptyId)
      screens.headlessRetention.disposeOnExit(ptyId)
    }
  }

  private settleEndedAgentStatus(ptyId: string): void {
    const { host, records, output, input } = this.deps
    output.agentStatusPublisher.clearLiveFacet(ptyId)
    host.inputs.reconcileAgentStatusForEndedProcess?.(
      records.collectAgentStatusPaneKeysForPty(ptyId)
    )
    void input.windowsAntigravityPromptFiles.discardForPty(ptyId)
  }

  private releaseHandle(ptyId: string): void {
    const { records, orchestration } = this.deps
    const handle = records.handleByPtyId.get(ptyId)
    if (!handle) {
      return
    }
    records.terminalIdentity.unbindPty(ptyId)
    if (records.terminalHandleRetirement.hasMovedOnFrom(handle, ptyId)) {
      return
    }
    orchestration.claudeAgentTeams.removeTeamForLeaderHandle(handle)
    records.terminalIdentity.removeSynthetic(handle)
    if (records.handles.get(handle)?.tabId.startsWith('pty:')) {
      records.terminalIdentity.removeHandle(handle)
    }
  }

  /** A reused PTY id must not inherit the titles and status its predecessor showed. */
  private forgetObservedState(ptyId: string): void {
    const { records, input, output, layout, ingestion } = this.deps
    ingestion.disposePtyTitleTracker(ptyId)
    output.forgetScanState(ptyId)
    records.terminalCwds.dropPartialReport(ptyId)
    input.agentPromptLifecycles.forgetTurns(ptyId)
    input.agentPromptCorrelation.clearForPty(ptyId)
    input.waitBlockedChecks.forget(ptyId)
    const pty = records.ptysById.get(ptyId)
    if (pty) {
      clearObservedPtyState(pty)
    }
    records.getLeavesForPty(ptyId).forEach(clearObservedLeafState)
    layout.markPaneLiveTitlesDirty(ptyId)
    input.waitBlockedChecks.primeBaselineFromSeededTail(ptyId)
  }
}

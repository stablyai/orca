import type { PairedRendererTerminals } from '../../session-tabs/restoration/paired-renderer-terminals'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout as MobileSessionProjection } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import { ExpiredSshPaneLeases } from '../../session-lifecycle/projection/expired-ssh-pane-leases'
import { SessionPtyOwnership } from '../../session-lifecycle/projection/session-pty-ownership'
import { OrcaRuntimeWithGetRuntimeId } from '../../workspaces/session-hosts/get-runtime-id'
import { PtyExitListeners } from './pty-exit-listeners'
import { getPtyTerminalState, getTerminalState } from '../wait/terminal-wait-results'
import type { RuntimePtyController } from './runtime-pty-controller-contract'
import type {
  AutomaticWorkResumeOutcome,
  AutomaticWorkResumePreview,
  AutomaticWorkStatusOutcome
} from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type {
  TerminalLimitStatus,
  TerminalLimitUpdate
} from '../../../../shared/terminal/runtime-policy/terminal-limit-policy'

/** The PTYs behind terminals: who controls and owns them, and whether each runs, was asked to stop or ended. */
export abstract class OrcaRuntimeWithPtyController extends OrcaRuntimeWithGetRuntimeId {
  protected abstract readonly pairedRendererTerminals: PairedRendererTerminals

  protected abstract findPtyForMobileTerminalTab(
    ...args: Parameters<MobileSessionProjection['findPtyForMobileTerminalTab']>
  ): ReturnType<MobileSessionProjection['findPtyForMobileTerminalTab']>

  protected readonly expiredSshPaneLeases = new ExpiredSshPaneLeases({
    getStore: () => this.store,
    getLeaves: () => this.leaves.values(),
    getPtys: () => this.ptysById,
    paneOf: (pty) => this.paneOfPty(pty)
  })

  protected readonly sessionPtyOwnership = new SessionPtyOwnership(this.expiredSshPaneLeases, {
    getStartedAt: () => this.startedAt,
    getPty: (ptyId) => this.ptysById.get(ptyId),
    paneOf: (pty) => this.paneOfPty(pty),
    findPtyForTab: (worktreeId, tab) => this.findPtyForMobileTerminalTab(worktreeId, tab),
    getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    isRendererTab: (tabId) => this.tabs.has(tabId),
    setPairedRendererSessionOwnership: (ptyId, owned) =>
      this.pairedRendererTerminals.setOwned(ptyId, owned)
  })

  protected readonly ptyExitListeners = new PtyExitListeners({
    hasRecord: (ptyId) => this.ptysById.has(ptyId),
    isKnownExited: (ptyId) => this.isPtyKnownExited(ptyId),
    getLifecycleGeneration: (ptyId) => this.ptyGenerations.of(ptyId)
  })

  protected workspaceSessionWorktreeHasRuntimeOwnedPtyCandidate(
    ...args: Parameters<SessionPtyOwnership['worktreeHasCandidate']>
  ): boolean {
    return this.sessionPtyOwnership.worktreeHasCandidate(...args)
  }

  protected collectRecentExpiredSshLeaseTabIdsByWorktree(): ReturnType<
    ExpiredSshPaneLeases['collectTabIdsByWorktree']
  > {
    return this.expiredSshPaneLeases.collectTabIdsByWorktree()
  }

  setPtyController(controller: RuntimePtyController | null): void {
    // Why: CLI terminal writes must go through the main-owned PTY registry
    // instead of tunneling back through renderer IPC, or live handles could
    // drift from the process they are supposed to control during reloads.
    if (this.ptyController !== controller) {
      this.ptyControllerGeneration++
      this.ptyController = controller
    }
  }

  /** Null when the local terminal owner has no fork gate (in-process fallback, older daemon). */
  async terminalLimit(update?: TerminalLimitUpdate): Promise<TerminalLimitStatus | null> {
    return (await this.ptyController?.terminalLimit?.(update)) ?? null
  }

  async getAutomaticWorkStatus(): Promise<AutomaticWorkStatusOutcome> {
    return (await this.ptyController?.getAutomaticWorkStatus?.()) ?? null
  }

  async resumeAutomaticWork(
    preview: AutomaticWorkResumePreview
  ): Promise<AutomaticWorkResumeOutcome> {
    return (await this.ptyController?.resumeAutomaticWork?.(preview)) ?? null
  }

  markPtyLivenessUnverifiable(ptyId: string, reason: string): void {
    this.ptyLiveness.markUnverifiable(ptyId, reason)
  }

  markPtyLivenessLive(ptyId: string, observedNoLaterThan?: number): void {
    this.ptyLiveness.markLive(ptyId, observedNoLaterThan)
  }

  getPtyLivenessVerdict(ptyId: string): PtyLivenessVerdict | null {
    return this.ptyLiveness.verdict(ptyId)
  }

  protected isPtyKnownExited(ptyId: string): boolean {
    const pty = this.ptysById.get(ptyId)
    if (pty) {
      // Disconnected can mean dropped relay contact; only exited state ends watching.
      return getPtyTerminalState(pty) === 'exited'
    }
    // Graph leaves can outlive or precede PTY records; consult both so dead-terminal waits cannot hang.
    return this.getLeavesForPty(ptyId).some((leaf) => getTerminalState(leaf) === 'exited')
  }

  subscribeToPtyExit(ptyId: string, listener: () => void): () => void {
    return this.ptyExitListeners.subscribe(ptyId, listener)
  }

  waitForPtyExitRecord(ptyId: string, timeoutMs: number): Promise<boolean> {
    return this.ptyExitListeners.waitForRecord(ptyId, timeoutMs)
  }

  markPtyStopRequested(ptyId: string, source?: 'operator'): void {
    this.intentionalPtyStops.noteStopRequest(ptyId, source)
    const pty = this.ptysById.get(ptyId)
    if (pty && !pty.connected) {
      pty.endedOutput = null // Closing an ended terminal releases what it printed.
    }
    this.stopRequestedPtyIds.add(ptyId) // Exit codes alone cannot identify operator closes (STA-4603).
    this.sidebarFacts?.workspaceActivity.refreshPty(ptyId)
  }

  /** A stop that failed or was refused: the PTY runs on, so nothing may read it as closing. */
  clearPtyStopRequest(ptyId: string): void {
    this.stopRequestedPtyIds.delete(ptyId)
    this.sidebarFacts?.workspaceActivity.refreshPty(ptyId)
  }

  isPtyStopRequested(ptyId: string): boolean {
    return this.stopRequestedPtyIds.has(ptyId)
  }
}

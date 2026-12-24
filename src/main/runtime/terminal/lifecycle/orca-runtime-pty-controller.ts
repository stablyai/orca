import type { OrcaRuntimeWithRestoreLivePairedRendererSessionOwnedMobileTerminals as RendererTerminalRescue } from '../../session-tabs/restoration/renderer-session-terminal-rescue'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout as MobileSessionProjection } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import { ExpiredSshPaneLeases } from '../../session-lifecycle/projection/expired-ssh-pane-leases'
import { SessionPtyOwnership } from '../../session-lifecycle/projection/session-pty-ownership'
import { OrcaRuntimeWithGetRuntimeId } from '../../workspaces/session-hosts/get-runtime-id'
import type { RuntimePtyController } from './runtime-pty-controller-contract'
import type {
  AutomaticWorkResumeOutcome,
  AutomaticWorkResumePreview,
  AutomaticWorkStatusOutcome
} from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import type {
  TerminalLimitStatus,
  TerminalLimitUpdate
} from '../../../../shared/terminal/runtime-policy/terminal-limit-policy'

export abstract class OrcaRuntimeWithPtyController extends OrcaRuntimeWithGetRuntimeId {
  protected abstract setPairedRendererSessionOwnership(
    ...args: Parameters<RendererTerminalRescue['setPairedRendererSessionOwnership']>
  ): ReturnType<RendererTerminalRescue['setPairedRendererSessionOwnership']>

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
      this.setPairedRendererSessionOwnership(ptyId, owned)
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
}

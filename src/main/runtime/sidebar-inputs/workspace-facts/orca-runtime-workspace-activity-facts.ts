import { OrcaRuntimeWithAgentTransitions } from '../../construction/orca-runtime-agent-transitions'
import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type {
  WorkspaceActivityFactsSnapshot,
  WorkspaceTerminalLiveness
} from '../../../../shared/sidebar-list/feed-facts/workspace-activity-facts'
import {
  buildWorkspaceReviewFacts,
  type WorkspaceReviewFactsSnapshot
} from '../../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import { SidebarClock } from '../sidebar-clock'
import {
  WorkspaceActivityFactsProducer,
  type WorkspaceSurfaceActivity
} from './workspace-activity-facts-producer'

type Runtime = OrcaRuntimeWithAgentTransitions

/** Refresh from coalesced session publications, graph attribution changes and PTY exits/verdicts/inventory sweeps that have no following publication. */
export abstract class OrcaRuntimeWithWorkspaceActivityFacts extends OrcaRuntimeWithAgentTransitions {
  readonly sidebarClock = new SidebarClock()
  readonly workspaceActivityFacts = new WorkspaceActivityFactsProducer({
    readSurfaces: (worktreeId) => this.readWorkspaceSurfaceActivity(worktreeId),
    resolveTabWorktreeId: (tabId) => this.tabs.get(tabId)?.worktreeId,
    clock: this.sidebarClock
  })

  getWorkspaceActivityFacts(): WorkspaceActivityFactsSnapshot {
    return this.workspaceActivityFacts.snapshot()
  }

  /** Read host-persisted PR facts on demand; windows save cache updates within a second, while orcad uses its existing profile. */
  async getWorkspaceReviewFacts(): Promise<WorkspaceReviewFactsSnapshot> {
    if (!this.store) {
      return { facts: {} }
    }
    const { worktrees } = await this.listResolvedWorktreeSnapshot()
    return {
      facts: buildWorkspaceReviewFacts(
        worktrees,
        this.store.getRepos(),
        this.store.getGitHubCache().pr
      )
    }
  }

  protected override installWindowGraph(...args: Parameters<Runtime['installWindowGraph']>) {
    const previousTabs = this.tabs
    const previousLeaves = this.leaves
    const result = super.installWindowGraph(...args)
    const delta = this.lastInstallActivityDelta
    this.lastInstallActivityDelta = null
    if (delta !== null) {
      if (delta.anyTabMovedOrRemoved) {
        this.workspaceActivityFacts.resyncAgentPanes()
      }
      if (delta.leafPtyChangedWorktrees.size > 0) {
        this.refreshWorkspaces(delta.leafPtyChangedWorktrees)
      }
      return result
    }
    // Only a tab moving workspace can change where an agent row is attributed.
    if (previousTabs !== this.tabs) {
      let movedOrRemoved = false
      for (const tab of this.tabs.values()) {
        if (previousTabs.get(tab.tabId)?.worktreeId !== tab.worktreeId) {
          movedOrRemoved = true
          break
        }
      }
      if (!movedOrRemoved) {
        for (const tabId of previousTabs.keys()) {
          if (!this.tabs.has(tabId)) {
            movedOrRemoved = true
            break
          }
        }
      }
      if (movedOrRemoved) {
        this.workspaceActivityFacts.resyncAgentPanes()
      }
    }
    // Refresh on graph replacement so stopped PTYs without panes stop counting immediately; previousLeaves remains intact.
    if (previousLeaves !== this.leaves) {
      this.refreshWorkspaces(leafPtyChangedWorktrees(previousLeaves, this.leaves))
    }
    return result
  }

  override markPtyStopRequested(ptyId: string, source?: 'operator'): void {
    super.markPtyStopRequested(ptyId, source)
    this.refreshWorkspaces(this.ptyWorktreeIds(ptyId))
  }

  override clearPtyStopRequest(ptyId: string): void {
    super.clearPtyStopRequest(ptyId)
    this.refreshWorkspaces(this.ptyWorktreeIds(ptyId))
  }

  protected override notifyMobileSessionTabsChangedNow(
    worktreeId: string,
    changeSequence: number
  ): void {
    super.notifyMobileSessionTabsChangedNow(worktreeId, changeSequence)
    this.workspaceActivityFacts.refreshWorkspace(worktreeId)
  }

  protected override notifyMobileSessionTabSnapshots(): void {
    super.notifyMobileSessionTabSnapshots()
    for (const worktreeId of this.mobileSessionTabsByWorktree.keys()) {
      this.workspaceActivityFacts.refreshWorkspace(worktreeId)
    }
  }

  protected override notifyMobileSessionTabsRemoved(worktreeId: string): void {
    super.notifyMobileSessionTabsRemoved(worktreeId)
    this.workspaceActivityFacts.refreshWorkspace(worktreeId)
  }

  protected override emitAbsorbedMobileSessionAliases(
    absorbedAliases: ReadonlyMap<string, readonly string[]>,
    changedWorktrees: Set<string>
  ): void {
    super.emitAbsorbedMobileSessionAliases(absorbedAliases, changedWorktrees)
    for (const worktreeId of absorbedAliases.keys()) {
      this.workspaceActivityFacts.refreshWorkspace(worktreeId)
    }
  }

  protected override emitChangedMobileSessionTabWorktrees(
    worktreeIds: Iterable<string>,
    delivery?: 'reconciliation',
    desktopChatOnly?: boolean
  ): void {
    super.emitChangedMobileSessionTabWorktrees(worktreeIds, delivery, desktopChatOnly)
    // Version-only desktop chat repairs do not change runtime tab membership or sidebar facts.
    if (delivery === 'reconciliation' && desktopChatOnly) {
      return
    }
    for (const worktreeId of worktreeIds) {
      this.workspaceActivityFacts.refreshWorkspace(worktreeId)
    }
  }

  override onPtyExit(...args: Parameters<Runtime['onPtyExit']>): ReturnType<Runtime['onPtyExit']> {
    // Read first: the exit may prune the PTY's record.
    const worktreeIds = this.ptyWorktreeIds(args[0])
    const worktreeId = this.ptysById.get(args[0])?.worktreeId
    const result = super.onPtyExit(...args)
    if (worktreeId) {
      this.orcadMigration.installDeferredShellHistory(worktreeId)
    }
    this.refreshWorkspaces(worktreeIds)
    return result
  }

  protected override rememberPtyLivenessVerdict(ptyId: string, verdict: PtyLivenessVerdict): void {
    const before = this.getPtyLivenessVerdict(ptyId)?.status
    super.rememberPtyLivenessVerdict(ptyId, verdict)
    // An inventory sweep re-confirms every PTY; only a changed verdict can change a fact.
    if (before !== verdict.status) {
      this.refreshWorkspaces(this.ptyWorktreeIds(ptyId))
    }
  }

  protected override async refreshPtyWorktreeRecordsWithControllerInventory(
    ...args: Parameters<Runtime['refreshPtyWorktreeRecordsWithControllerInventory']>
  ): ReturnType<Runtime['refreshPtyWorktreeRecordsWithControllerInventory']> {
    const livenessOf = (ptyId: string, connected: boolean): string =>
      `${connected}:${this.getPtyLivenessVerdict(ptyId)?.status ?? ''}`
    const before = new Map(
      [...this.ptysById].map(([id, pty]) => [id, livenessOf(id, pty.connected)])
    )
    try {
      return await super.refreshPtyWorktreeRecordsWithControllerInventory(...args)
    } finally {
      const changed = new Set<string>()
      for (const pty of this.ptysById.values()) {
        if (before.get(pty.ptyId) !== livenessOf(pty.ptyId, pty.connected)) {
          changed.add(pty.worktreeId)
        }
      }
      this.refreshWorkspaces(changed)
    }
  }

  // Asked to stop with no pane left: the window that closed it already shows it gone.
  private isClosing(ptyId: string): boolean {
    return this.isPtyStopRequested(ptyId) && this.getLeavesForPty(ptyId).length === 0
  }

  private ptyWorktreeIds(ptyId: string): Set<string> {
    const worktreeIds = new Set(this.getLeavesForPty(ptyId).map((leaf) => leaf.worktreeId))
    const recorded = this.ptysById.get(ptyId)?.worktreeId
    return recorded ? worktreeIds.add(recorded) : worktreeIds
  }

  private refreshWorkspaces(worktreeIds: Iterable<string>): void {
    for (const worktreeId of worktreeIds) {
      this.workspaceActivityFacts.refreshWorkspace(worktreeId)
    }
  }

  private readWorkspaceSurfaceActivity(worktreeId: string): WorkspaceSurfaceActivity {
    const tabs = this.mobileSessionTabsByWorktree.get(worktreeId)?.tabs ?? []
    return {
      terminal: this.readWorkspaceTerminalLiveness(worktreeId),
      browser: tabs.some((tab) => tab.type === 'browser'),
      structuredChat: tabs.some((tab) => tab.type === 'agent-session')
    }
  }

  // Match all workspace path spellings; lost-contact terminals stay unverifiable even if records read connected or closing.
  private readWorkspaceTerminalLiveness(worktreeId: string): WorkspaceTerminalLiveness | null {
    const key = worktreeIdentityKey(worktreeId)
    const owns = (id: string): boolean => id === worktreeId || worktreeIdentityKey(id) === key
    let unverifiable = false
    for (const group of this.leavesByPtyId.values()) {
      for (const surface of group) {
        if (surface.ptyId === null || !owns(surface.worktreeId)) {
          continue
        }
        if (this.getPtyLivenessVerdict(surface.ptyId)?.status === 'unverifiable') {
          unverifiable = true
        } else if (surface.connected && !this.isClosing(surface.ptyId)) {
          return 'live'
        }
      }
    }
    for (const surface of this.ptysById.values()) {
      if (surface.ptyId === null || !owns(surface.worktreeId)) {
        continue
      }
      if (this.getPtyLivenessVerdict(surface.ptyId)?.status === 'unverifiable') {
        unverifiable = true
      } else if (surface.connected && !this.isClosing(surface.ptyId)) {
        return 'live'
      }
    }
    return unverifiable ? 'unverifiable' : null
  }
}

function leafPtyChangedWorktrees(
  before: ReadonlyMap<string, { worktreeId: string; ptyId: string | null }>,
  after: ReadonlyMap<string, { worktreeId: string; ptyId: string | null }>
): Set<string> {
  const changed = new Set<string>()
  for (const [leafId, leaf] of before) {
    const next = after.get(leafId)
    if (next?.ptyId !== leaf.ptyId || next.worktreeId !== leaf.worktreeId) {
      changed.add(leaf.worktreeId)
    }
  }
  for (const [leafId, leaf] of after) {
    const previous = before.get(leafId)
    if (previous?.ptyId !== leaf.ptyId || previous.worktreeId !== leaf.worktreeId) {
      changed.add(leaf.worktreeId)
    }
  }
  return changed
}

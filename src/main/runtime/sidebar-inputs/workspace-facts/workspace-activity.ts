import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { WorkspaceTerminalLiveness } from '../../../../shared/sidebar-list/feed-facts/workspace-activity-facts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import type { InstalledWindowGraphActivityDelta } from '../../session-graph/incremental-window-graph-install'
import type { SessionTabsPublication } from '../../session-tabs/publication/session-tabs-publication'
import type { TerminalIdentitySource } from '../../terminal/identity/terminal-identity-source'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import type { SidebarClock } from '../sidebar-clock'
import { WorkspaceActivityFactsProducer } from './workspace-activity-facts-producer'
import type { WorkspaceSurfaceActivity } from './workspace-activity-facts-producer'

/** The terminals and tabs activity is read from. A graph install replaces the maps behind functions. */
export type WorkspaceActivityDeps = {
  tabs(): TerminalIdentitySource['tabs']
  leaves(): TerminalIdentitySource['leaves']
  leavesByPtyId(): ReadonlyMap<string, readonly RuntimeLeafRecord[]>
  getLeavesForPty(ptyId: string): readonly RuntimeLeafRecord[]
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  getPtyLivenessVerdict(ptyId: string): PtyLivenessVerdict | null
  isPtyStopRequested(ptyId: string): boolean
  mobileSessionTabsByWorktree: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>
  sessionTabsPublication: Pick<SessionTabsPublication, 'onPublished'>
}

export type ShownPanes = {
  tabs: TerminalIdentitySource['tabs']
  leaves: TerminalIdentitySource['leaves']
}

/** Refresh from coalesced session publications, graph attribution changes and PTY exits/verdicts/inventory sweeps that have no following publication. */
export class WorkspaceActivity {
  readonly facts: WorkspaceActivityFactsProducer

  constructor(
    private readonly deps: WorkspaceActivityDeps,
    clock: SidebarClock
  ) {
    this.facts = new WorkspaceActivityFactsProducer({
      readSurfaces: (worktreeId) => this.readWorkspaceSurfaceActivity(worktreeId),
      resolveTabWorktreeId: (tabId) => deps.tabs().get(tabId)?.worktreeId,
      clock
    })
    deps.sessionTabsPublication.onPublished((worktreeIds) => this.refreshWorkspaces(worktreeIds))
  }

  /** The maps a graph install is about to replace, for `graphInstalled` to compare. */
  shownPanes(): ShownPanes {
    return { tabs: this.deps.tabs(), leaves: this.deps.leaves() }
  }

  /** `delta` is what an incremental install changed; a full install (null) is compared whole. */
  graphInstalled(previous: ShownPanes, delta: InstalledWindowGraphActivityDelta | null): void {
    if (delta !== null) {
      if (delta.anyTabMovedOrRemoved) {
        this.facts.resyncAgentPanes()
      }
      if (delta.leafPtyChangedWorktrees.size > 0) {
        this.refreshWorkspaces(delta.leafPtyChangedWorktrees)
      }
      return
    }
    // Only a tab moving workspace can change where an agent row is attributed.
    if (anyTabMovedOrRemoved(previous.tabs, this.deps.tabs())) {
      this.facts.resyncAgentPanes()
    }
    // Refresh on graph replacement so stopped PTYs without panes stop counting immediately; the previous leaves remain intact.
    const leaves = this.deps.leaves()
    if (previous.leaves !== leaves) {
      this.refreshWorkspaces(leafPtyChangedWorktrees(previous.leaves, leaves))
    }
  }

  /** Runs an inventory refresh and re-reads the workspaces whose terminals it found changed. */
  async aroundInventory<T>(refreshInventory: () => Promise<T>): Promise<T> {
    const livenessOf = (ptyId: string, connected: boolean): string =>
      `${connected}:${this.deps.getPtyLivenessVerdict(ptyId)?.status ?? ''}`
    const before = new Map(
      [...this.deps.ptysById].map(([id, pty]) => [id, livenessOf(id, pty.connected)])
    )
    try {
      return await refreshInventory()
    } finally {
      const changed = new Set<string>()
      for (const pty of this.deps.ptysById.values()) {
        if (before.get(pty.ptyId) !== livenessOf(pty.ptyId, pty.connected)) {
          changed.add(pty.worktreeId)
        }
      }
      this.refreshWorkspaces(changed)
    }
  }

  workspacesOfPty(ptyId: string): Set<string> {
    const worktreeIds = new Set(this.deps.getLeavesForPty(ptyId).map((leaf) => leaf.worktreeId))
    const recorded = this.deps.ptysById.get(ptyId)?.worktreeId
    return recorded ? worktreeIds.add(recorded) : worktreeIds
  }

  refreshPty(ptyId: string): void {
    this.refreshWorkspaces(this.workspacesOfPty(ptyId))
  }

  refreshWorkspaces(worktreeIds: Iterable<string>): void {
    for (const worktreeId of worktreeIds) {
      this.facts.refreshWorkspace(worktreeId)
    }
  }

  // Asked to stop with no pane left: the window that closed it already shows it gone.
  private isClosing(ptyId: string): boolean {
    return this.deps.isPtyStopRequested(ptyId) && this.deps.getLeavesForPty(ptyId).length === 0
  }

  private readWorkspaceSurfaceActivity(worktreeId: string): WorkspaceSurfaceActivity {
    const tabs = this.deps.mobileSessionTabsByWorktree.get(worktreeId)?.tabs ?? []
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
    for (const group of this.deps.leavesByPtyId().values()) {
      for (const surface of group) {
        if (surface.ptyId === null || !owns(surface.worktreeId)) {
          continue
        }
        if (this.deps.getPtyLivenessVerdict(surface.ptyId)?.status === 'unverifiable') {
          unverifiable = true
        } else if (surface.connected && !this.isClosing(surface.ptyId)) {
          return 'live'
        }
      }
    }
    for (const surface of this.deps.ptysById.values()) {
      if (surface.ptyId === null || !owns(surface.worktreeId)) {
        continue
      }
      if (this.deps.getPtyLivenessVerdict(surface.ptyId)?.status === 'unverifiable') {
        unverifiable = true
      } else if (surface.connected && !this.isClosing(surface.ptyId)) {
        return 'live'
      }
    }
    return unverifiable ? 'unverifiable' : null
  }
}

function anyTabMovedOrRemoved(before: ShownPanes['tabs'], after: ShownPanes['tabs']): boolean {
  if (before === after) {
    return false
  }
  for (const tab of after.values()) {
    if (before.get(tab.tabId)?.worktreeId !== tab.worktreeId) {
      return true
    }
  }
  for (const tabId of before.keys()) {
    if (!after.has(tabId)) {
      return true
    }
  }
  return false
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

import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSyncWindowGraph
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { MobileSessionSnapshotsByWorktree } from '../session-tabs/publication/mobile-session-snapshots-by-worktree'
import type { AcceptedRendererMobileSnapshot } from '../session-tabs/restoration/mobile-session-sync-tracker'
import type { TerminalIdentitySource } from '../terminal/identity/terminal-identity-source'
import { MainRowStatusMembersCollector } from './main-row-status-members'
import type { RendererStatusReplica } from './renderer-status-replica'
import { collectWindowStatusMembers } from './window-status-membership'
import type { WindowStatusReplicaPool } from './window-status-replica-pool'

export type RendererStatusMembershipHost = {
  readonly terminals: Pick<TerminalIdentitySource, 'tabs' | 'leaves'>
  readonly snapshots: MobileSessionSnapshotsByWorktree
  readonly acceptedRendererSnapshots: ReadonlyMap<string, AcceptedRendererMobileSnapshot>
  getLeafKey(tabId: string, leafId: string): string
  statusReplicas(): WindowStatusReplicaPool
  captureMainOwnership(): (worktreeId: string) => boolean
  mainOwnedWorkspaces(): ReadonlySet<string> | null
}

/** Which panes each window's status replica answers for, kept in step with its installed graph. */
export class RendererStatusMembership {
  /** Per-window held rows each main-written workspace's replica members were last taken from. */
  private readonly membersFrom = new WeakMap<
    RendererStatusReplica,
    Map<string, RuntimeMobileSessionTabsSnapshot>
  >()
  private readonly mainRowCollectors = new WeakMap<
    RendererStatusReplica,
    MainRowStatusMembersCollector
  >()

  constructor(private readonly host: RendererStatusMembershipHost) {}

  captureBindings(
    graph: RuntimeSyncWindowGraph,
    worktrees: ReadonlySet<string>,
    boundWorktrees?: Set<string>
  ): Map<string, string | null> {
    const { terminals, getLeafKey } = this.host
    const bindings = new Map<string, string | null>()
    for (const leaf of graph.leaves) {
      if (
        isTerminalLeafId(leaf.leafId) &&
        (worktrees.has(leaf.worktreeId) ||
          terminals.leaves.get(getLeafKey(leaf.tabId, leaf.leafId))?.ptyId !== leaf.ptyId)
      ) {
        bindings.set(makePaneKey(leaf.tabId, leaf.leafId), leaf.ptyId)
        boundWorktrees?.add(leaf.worktreeId)
      }
    }
    return bindings
  }

  reconcile(
    windowId: number,
    rendererGeneration: string,
    isAuthoritative: boolean,
    graph: RuntimeSyncWindowGraph,
    rawBindings: ReadonlyMap<string, string | null>,
    changedMobileWorktrees: Set<string>,
    boundWorktrees?: ReadonlySet<string>
  ): void {
    const { terminals, snapshots, acceptedRendererSnapshots, getLeafKey } = this.host
    const pool = this.host.statusReplicas()
    const replica = pool.ensureReplica(windowId)
    let fromMap = this.membersFrom.get(replica)
    if (!fromMap) {
      fromMap = new Map()
      this.membersFrom.set(replica, fromMap)
    }
    let mainRowCollector = this.mainRowCollectors.get(replica)
    if (!mainRowCollector) {
      mainRowCollector = new MainRowStatusMembersCollector()
      this.mainRowCollectors.set(replica, mainRowCollector)
    }
    const { members, reconciled } = collectWindowStatusMembers({
      pool,
      windowId,
      isAuthoritative,
      graph,
      rawBindings,
      changedMobileWorktrees,
      fromMap,
      mainWrites: this.host.captureMainOwnership(),
      getLeafWorktreeId: (tabId, leafId) =>
        terminals.leaves.get(getLeafKey(tabId, leafId))?.worktreeId,
      getLeafPaneTitle: (tabId, leafId) =>
        terminals.leaves.get(getLeafKey(tabId, leafId))?.paneTitle ?? undefined,
      getStoredSnapshot: (worktreeId) => snapshots.get(worktreeId),
      getAcceptedStamp: (worktreeId) => acceptedRendererSnapshots.get(worktreeId),
      allStoredWorktreeIds: () => snapshots.keys(),
      mainRowCollector,
      mainRowContext: {
        owned: this.host.mainOwnedWorkspaces(),
        snapshots,
        tabs: terminals.tabs,
        leaves: terminals.leaves,
        getLeafKey
      },
      boundWorktrees
    })
    for (const worktreeId of pool.reconcileGraph(
      windowId,
      rendererGeneration,
      members,
      reconciled
    )) {
      if (!changedMobileWorktrees.has(worktreeId)) {
        const stored = snapshots.get(worktreeId)
        if (stored) {
          snapshots.set(worktreeId, { ...stored, snapshotVersion: stored.snapshotVersion + 1 })
        }
      }
      changedMobileWorktrees.add(worktreeId)
    }
  }
}

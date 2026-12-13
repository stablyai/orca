import { rendererStatusReplica, type RendererStatusMember } from './renderer-status-replica'
import { isTerminalLeafId, makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type {
  RendererStatusPublication,
  RendererStatusAck
} from '../../../shared/agent-status/renderer-status-publication'
import { OrcaRuntimeWithAttachWindow } from './session-graph-promotion'
import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraph
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { startedMainTerminalSurfaces } from '../terminal/surface/main-terminal-surfaces'
import { MainRowStatusMembersCollector } from './main-row-status-members'

export abstract class OrcaRuntimeWithAdmitWindowPublisher extends OrcaRuntimeWithAttachWindow {
  protected abstract hasTerminalStatusListeners(): boolean

  shouldRelayTerminalBrowserOpens(): boolean {
    return this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID
  }

  syncRendererAgentStatus(windowId: number, batch: RendererStatusPublication): RendererStatusAck {
    if (windowId !== this.authoritativeWindowId || this.rendererGeneration !== batch.epoch) {
      return { accepted: false, reason: 'superseded' }
    }
    if (this.graphStatus !== 'ready') {
      return { accepted: false, reason: 'not-ready' }
    }
    const { worktrees, ...ack } = rendererStatusReplica(this).apply(batch)
    // Terminal status: with only chat-scoped listeners, owe the bump and build no frame.
    const listened = this.hasTerminalStatusListeners()
    for (const worktreeId of worktrees) {
      const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
      if (!snapshot) {
        continue
      }
      if (!listened) {
        this.mobileSessionTabsByWorktree.oweUnpublishedVersion(worktreeId)
        continue
      }
      // Status changes invalidate only this phone frame; graph hydration and activity stay idle.
      this.mobileSessionTabsByWorktree.set(worktreeId, {
        ...snapshot,
        snapshotVersion: snapshot.snapshotVersion + 1
      })
      this.scheduleMobileSessionTabsChanged(worktreeId)
    }
    return ack
  }

  private readonly mainRowStatusMembers = new MainRowStatusMembersCollector()

  /** The rows main writes are its own, so their panes join the replica from them, not a frame. */
  private addMainRowStatusMembers(
    members: Map<string, RendererStatusMember>,
    reconciled: Set<string>,
    retained: Set<string>,
    rawBindings: ReadonlyMap<string, string | null>,
    changedMobileWorktrees: ReadonlySet<string>,
    boundWorktrees?: ReadonlySet<string>
  ): void {
    this.mainRowStatusMembers.collect(
      {
        owned: startedMainTerminalSurfaces(this)?.ownedWorkspaces() ?? null,
        snapshots: this.mobileSessionTabsByWorktree,
        tabs: this.tabs,
        leaves: this.leaves,
        getLeafKey: (tabId, leafId) => this.getLeafKey(tabId, leafId)
      },
      members,
      reconciled,
      retained,
      rawBindings,
      changedMobileWorktrees,
      boundWorktrees
    )
  }

  protected captureRendererStatusBindings(
    graph: RuntimeSyncWindowGraph,
    worktrees: ReadonlySet<string>,
    boundWorktrees?: Set<string>
  ): Map<string, string | null> {
    const bindings = new Map<string, string | null>()
    for (const leaf of graph.leaves) {
      if (
        isTerminalLeafId(leaf.leafId) &&
        (worktrees.has(leaf.worktreeId) ||
          this.leaves.get(this.getLeafKey(leaf.tabId, leaf.leafId))?.ptyId !== leaf.ptyId)
      ) {
        bindings.set(makePaneKey(leaf.tabId, leaf.leafId), leaf.ptyId)
        boundWorktrees?.add(leaf.worktreeId)
      }
    }
    return bindings
  }

  protected reconcileRendererStatusMembership(
    rendererGeneration: string,
    graph: RuntimeSyncWindowGraph,
    rawBindings: ReadonlyMap<string, string | null>,
    changedMobileWorktrees: Set<string>,
    boundWorktrees?: ReadonlySet<string>
  ): void {
    const replica = rendererStatusReplica(this)
    replica.beginEpoch(rendererGeneration)
    const members = new Map<string, RendererStatusMember>()
    const reconciled = new Set(changedMobileWorktrees)
    const retained = new Set(changedMobileWorktrees)
    for (const snapshot of graph.mobileSessionTabs ?? []) {
      if (!reconciled.has(snapshot.worktree)) {
        continue
      }
      retained.delete(snapshot.worktree)
      const accepted = this.acceptedRendererMobileSnapshotByWorktree.get(snapshot.worktree)
      if (
        !accepted ||
        accepted.publicationEpoch !== snapshot.publicationEpoch ||
        accepted.rendererVersion !== snapshot.snapshotVersion
      ) {
        if (accepted) {
          reconciled.delete(snapshot.worktree)
        }
        continue
      }
      const storedIds = new Set(
        this.mobileSessionTabsByWorktree.get(snapshot.worktree)?.tabs.map((tab) => tab.id)
      )
      for (const tab of snapshot.tabs) {
        if (tab.type !== 'terminal' || !storedIds.has(tab.id) || !isTerminalLeafId(tab.leafId)) {
          continue
        }
        const paneKey = makePaneKey(tab.parentTabId, tab.leafId)
        members.set(paneKey, {
          paneKey,
          leafId: tab.leafId,
          worktreeId: snapshot.worktree,
          rendererPtyId: rawBindings.has(paneKey) ? rawBindings.get(paneKey)! : (tab.ptyId ?? null),
          statusSuppressionTitle: tab.statusSuppressionTitle ?? ''
        })
      }
    }
    this.addMainRowStatusMembers(
      members,
      reconciled,
      retained,
      rawBindings,
      changedMobileWorktrees,
      boundWorktrees
    )
    for (const worktreeId of retained) {
      const stored = this.mobileSessionTabsByWorktree.get(worktreeId)
      const storedKeys = new Set<string>(
        stored?.tabs.flatMap((tab) =>
          tab.type === 'terminal' && isTerminalLeafId(tab.leafId)
            ? [makePaneKey(tab.parentTabId, tab.leafId)]
            : []
        )
      )
      for (const member of replica.membersForWorktree(worktreeId)) {
        if (storedKeys.has(member.paneKey)) {
          members.set(member.paneKey, {
            ...member,
            rendererPtyId: rawBindings.has(member.paneKey)
              ? rawBindings.get(member.paneKey)!
              : member.rendererPtyId
          })
        }
      }
    }
    for (const worktreeId of replica.reconcileGraph(members, reconciled)) {
      if (!changedMobileWorktrees.has(worktreeId)) {
        const stored = this.mobileSessionTabsByWorktree.get(worktreeId)
        if (stored) {
          this.mobileSessionTabsByWorktree.set(worktreeId, {
            ...stored,
            snapshotVersion: stored.snapshotVersion + 1
          })
        }
      }
      changedMobileWorktrees.add(worktreeId)
    }
  }

  protected admitWindowPublisher(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph
  ): string | null | undefined {
    if (
      windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID &&
      this.headlessGraphFallbackAvailable
    ) {
      if (windowId !== this.pendingHeadlessPromotionWindowId) {
        throw new Error('Runtime graph publisher does not match the pending desktop promotion')
      }
      // Accept late healthy graphs after failed promotion restores headless authority.
      this.attachWindow(windowId)
    }
    if (this.authoritativeWindowId === null) {
      this.authoritativeWindowId = windowId
    }
    if (windowId !== this.authoritativeWindowId) {
      throw new Error('Runtime graph publisher does not match the authoritative window')
    }
    const rendererGeneration =
      windowId === HEADLESS_RUNTIME_WINDOW_ID
        ? null
        : 'rendererGeneration' in graph && typeof graph.rendererGeneration === 'string'
          ? graph.rendererGeneration
          : undefined
    if (
      typeof rendererGeneration === 'string' &&
      rendererGeneration === this.rendererGeneration &&
      this.graphStatus !== 'ready'
    ) {
      throw new Error('Runtime graph publisher belongs to a superseded renderer generation')
    }
    return rendererGeneration
  }

  protected recordWindowShownWorkspace(
    windowId: number,
    graph: RuntimeSyncWindowGraph,
    republishedByMain = false
  ): void {
    if (windowId === HEADLESS_RUNTIME_WINDOW_ID) {
      this.windowShownWorkspace = undefined
      return
    }
    if (
      !republishedByMain &&
      windowId === this.authoritativeWindowId &&
      graph.shownWorkspace !== undefined
    ) {
      this.windowShownWorkspace = graph.shownWorkspace
        ? { hostId: graph.shownWorkspace.hostId, worktreeId: graph.shownWorkspace.worktreeId }
        : null
    }
  }
}

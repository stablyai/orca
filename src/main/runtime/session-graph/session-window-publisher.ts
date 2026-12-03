import { rendererStatusReplica, type RendererStatusMember } from './renderer-status-replica'
import {
  isTerminalLeafId,
  makePaneKey,
  parsePaneKey
} from '../../../shared/workspace-layout/stable-pane-id'
import { isTabWide } from '../session-tabs/layout/main-session-tab-rows'
import type {
  RendererStatusPublication,
  RendererStatusAck
} from '../../../shared/agent-status/renderer-status-publication'
import { OrcaRuntimeWithAttachWindow } from './session-graph-promotion'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraph,
  RuntimeSyncWindowGraphResult
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export abstract class OrcaRuntimeWithAdmitWindowPublisher extends OrcaRuntimeWithAttachWindow {
  protected abstract hasTerminalStatusListeners(): boolean

  syncRendererAgentStatus(windowId: number, batch: RendererStatusPublication): RendererStatusAck {
    if (windowId !== this.authoritativeWindowId) {
      const publisher = this.windowPublishers.get(windowId)
      if (!publisher || publisher.rendererGeneration !== batch.epoch) {
        return { accepted: false, reason: 'superseded' }
      }
      if (publisher.status !== 'ready' || this.graphStatus !== 'ready') {
        return { accepted: false, reason: 'not-ready' }
      }
      return { accepted: true }
    }
    if (this.rendererGeneration !== batch.epoch) {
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

  /** The rows main writes are its own, so their panes join the replica from them, not a frame. */
  private addMainRowStatusMembers(
    members: Map<string, RendererStatusMember>,
    reconciled: Set<string>,
    retained: Set<string>,
    rawBindings: ReadonlyMap<string, string | null>,
    changedMobileWorktrees: ReadonlySet<string>
  ): void {
    const boundTabIds = new Set(
      [...rawBindings.keys()].flatMap((paneKey) => parsePaneKey(paneKey)?.tabId ?? [])
    )
    const mainWrites = this.captureMainOwnership()
    for (const [worktreeId, stored] of this.mobileSessionTabsByWorktree) {
      if (!mainWrites(worktreeId)) {
        continue
      }
      const changed =
        changedMobileWorktrees.has(worktreeId) ||
        this.statusMembersFrom.get(worktreeId) !== stored ||
        stored.tabs.some((tab) => tab.type === 'terminal' && boundTabIds.has(tab.parentTabId))
      if (!changed) {
        continue
      }
      this.statusMembersFrom.set(worktreeId, stored)
      reconciled.add(worktreeId)
      retained.delete(worktreeId)
      for (const tab of stored.tabs) {
        if (tab.type !== 'terminal' || !isTerminalLeafId(tab.leafId)) {
          continue
        }
        const paneKey = makePaneKey(tab.parentTabId, tab.leafId)
        const leafTitle =
          this.leaves.get(this.getLeafKey(tab.parentTabId, tab.leafId))?.paneTitle?.trim() ||
          tab.parentLayout?.titlesByLeafId?.[tab.leafId]?.trim()
        members.set(paneKey, {
          paneKey,
          leafId: tab.leafId,
          worktreeId,
          rendererPtyId: rawBindings.has(paneKey) ? rawBindings.get(paneKey)! : (tab.ptyId ?? null),
          // What hides a Claude management title's status, as the window's rows named it.
          statusSuppressionTitle: leafTitle || (isTabWide(tab) ? tab.title : '')
        })
      }
    }
  }

  /** The held rows each main-written workspace's replica members were last taken from. */
  private readonly statusMembersFrom = new Map<string, RuntimeMobileSessionTabsSnapshot>()

  protected captureRendererStatusBindings(
    graph: RuntimeSyncWindowGraph,
    worktrees: ReadonlySet<string>
  ): Map<string, string | null> {
    const bindings = new Map<string, string | null>()
    for (const leaf of graph.leaves) {
      if (
        isTerminalLeafId(leaf.leafId) &&
        (worktrees.has(leaf.worktreeId) ||
          this.leaves.get(this.getLeafKey(leaf.tabId, leaf.leafId))?.ptyId !== leaf.ptyId)
      ) {
        bindings.set(makePaneKey(leaf.tabId, leaf.leafId), leaf.ptyId)
      }
    }
    return bindings
  }

  protected reconcileRendererStatusMembership(
    rendererGeneration: string,
    graph: RuntimeSyncWindowGraph,
    rawBindings: ReadonlyMap<string, string | null>,
    changedMobileWorktrees: Set<string>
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
    this.addMainRowStatusMembers(members, reconciled, retained, rawBindings, changedMobileWorktrees)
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
      if (windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
        this.windowPublishers.ensure(windowId)
      }
    }
    const isAuthoritative = windowId === this.authoritativeWindowId
    let publisher = this.windowPublishers.get(windowId)
    if (!isAuthoritative && !publisher) {
      throw new Error('Runtime graph publisher does not match the authoritative window')
    }
    if (isAuthoritative && windowId !== HEADLESS_RUNTIME_WINDOW_ID && !publisher) {
      publisher = this.windowPublishers.ensure(windowId)
    }
    const rendererGeneration =
      windowId === HEADLESS_RUNTIME_WINDOW_ID
        ? null
        : 'rendererGeneration' in graph && typeof graph.rendererGeneration === 'string'
          ? graph.rendererGeneration
          : undefined
    const priorGeneration =
      publisher?.rendererGeneration ?? (isAuthoritative ? this.rendererGeneration : null)
    const publisherStatus = publisher ? publisher.status : this.graphStatus
    if (
      typeof rendererGeneration === 'string' &&
      rendererGeneration === priorGeneration &&
      (publisherStatus !== 'ready' || this.graphStatus !== 'ready')
    ) {
      throw new Error('Runtime graph publisher belongs to a superseded renderer generation')
    }
    return rendererGeneration
  }

  protected buildWindowGraphSyncReply(args: {
    windowId: number
    graph: RuntimeSyncWindowGraph
    options?: { includeAgentSenders?: boolean; republishedByMain?: boolean }
    headlessSeq: { value: number }
    mobileSessionResyncWorktrees: ReadonlySet<string>
  }): () => RuntimeSyncWindowGraphResult | Promise<RuntimeSyncWindowGraphResult> {
    const { windowId, graph, options, headlessSeq, mobileSessionResyncWorktrees } = args
    const omitSenders =
      options?.includeAgentSenders === false || windowId === HEADLESS_RUNTIME_WINDOW_ID
    return this.windowPublishers.buildGraphReply({
      windowId,
      republishedByMain: options?.republishedByMain,
      headlessSeq,
      isCurrentState: () => ({
        authoritativeWindowId: this.authoritativeWindowId,
        graphStatus: this.graphStatus
      }),
      withPreparedSenders: omitSenders
        ? undefined
        : (consume) => this.agentProjections.senders.withPreparedPublication(consume),
      buildPayload: () => {
        const nativeChatLaunchDraftResolutions =
          this.getNativeChatLaunchDraftResolutionClientEventSnapshot().map(
            ({ tabId, text, createdAt }) => ({ tabId, text, createdAt })
          )
        return {
          ...this.getStatus(),
          ...(omitSenders ? {} : this.agentSenderGraphReply(graph.agentSenderBase)),
          ...this.agentProjections.orchestrationReply.since(graph.agentOrchestrationBase),
          ...(nativeChatLaunchDraftResolutions.length > 0
            ? { nativeChatLaunchDraftResolutions }
            : {}),
          ...(mobileSessionResyncWorktrees.size > 0
            ? { mobileSessionResyncWorktrees: [...mobileSessionResyncWorktrees] }
            : {})
        }
      }
    })
  }
}

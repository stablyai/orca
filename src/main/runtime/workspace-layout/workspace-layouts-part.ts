import { ACTIVITY_WINDOW_KEY } from '#shared/window-ownership/window-claim-types'
import type { RemoteLayoutSnapshot } from '#shared/remote-runtime/session-graph/remote-layout-snapshot'
import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import type {
  LayoutCommandRunOptions,
  RuntimeLayoutApplyRun,
  WindowLayoutCommand
} from '../terminal/layout/runtime-layout-apply'
import { withClosedTabPtyCleanup } from '../terminal/recovery/layout-command-pane-starts'
import {
  WorkspaceLayoutStream,
  type WorkspaceLayoutReads
} from '../terminal/surface/workspace-layout-stream'
import { applyPureClientRemoteLayoutCommand } from '../window-ownership/runtime-pure-client-layout-command'
import { RuntimeSplitWorkspaces } from '../window-ownership/runtime-split-workspace-layout'
import { LayoutCommandWrites } from './layout-command-writes'
import { RemoteServerLayoutManager } from './remote-server-layout-client'
import { WindowLayoutReadiness } from './window-layout-readiness'
import type { WorkspaceLayouts, WorkspaceLayoutsDeps } from './workspace-layouts-contract'

export class WorkspaceLayoutsPart implements WorkspaceLayouts {
  readonly remoteServerLayouts = new RemoteServerLayoutManager((windowKey, ws) =>
    this.deps.window.windowOwnership.shareOf(windowKey, ws)
  )
  readonly splitWorkspaces: RuntimeSplitWorkspaces
  readonly workspaceLayoutStream: WorkspaceLayoutStream

  private readonly commandWrites: LayoutCommandWrites
  // Rebind PTYs whose workspace already belonged to this window before it opened.
  private readonly windowReadiness = new WindowLayoutReadiness((windowKey) =>
    this.deps.window.windowOwnership.syncWindowPtyHolders(windowKey)
  )

  constructor(private readonly deps: WorkspaceLayoutsDeps) {
    this.commandWrites = new LayoutCommandWrites(deps, this.answerLayoutWrite, {
      tabOf: (key, tabId) =>
        this.savedPartitionOf(key)?.layout.workspaces[key]?.tabs.find((tab) => tab.id === tabId),
      activeGroupOf: (key) =>
        this.savedPartitionOf(key)?.desktopView?.activeGroupIdByWorktree?.[key]
    })
    const resolveWorkspace = (key: string) => deps.catalog.resolveWorkspaceIdentity(key)
    this.splitWorkspaces = new RuntimeSplitWorkspaces({
      ownership: deps.window.windowOwnership,
      sessionHostOf: (key) => deps.sessions.findSessionHostId(key),
      readPartition: (hostId) => this.workspaceLayoutStream.readPartition(hostId),
      remoteLayouts: () => this.remoteServerLayouts,
      resolveWorkspace,
      apply: (command, run) => this.applySplitWorkspaceCommand(command, run)
    })
    this.workspaceLayoutStream = new WorkspaceLayoutStream({
      store: () => deps.host.store,
      homeHostId: (key) => deps.sessions.layoutStreamHostIdOf(key),
      liveTitle: (ptyId) => deps.records.terminalTitles.display(ptyId) || null,
      routeListingToken: () => deps.sessions.getTwinRepoRouteListingToken(),
      isExcludedPartition: (hostId) => deps.sessions.isLayoutPartitionExcluded(hostId),
      refreshRetainedSourceExclusions: (invalidation) =>
        deps.sessions.refreshRetainedSourcePartitionExclusions(invalidation),
      remoteGroupIds: (key) =>
        deps.window.windowOwnership.groups.remoteView(key, resolveWorkspace)?.groupIds,
      remoteTerminalHandle: (ptyId) => deps.records.resolveRemotePaneTerminalHandle(ptyId),
      isQuitting: () => deps.window.isFrozenForQuit(),
      ...deps.records.paneStarts.sources()
    })
  }

  get workspaceLayoutReads(): WorkspaceLayoutReads {
    return this.workspaceLayoutStream
  }

  applyLayoutCommand(
    command: WindowLayoutCommand,
    run?: RuntimeLayoutApplyRun
  ): Promise<LayoutApplyReply> {
    return (
      this.splitWorkspaces.route(command, run) ??
      applyPureClientRemoteLayoutCommand(
        this.remoteServerLayouts,
        (key) => this.deps.catalog.resolveWorkspaceIdentity(key),
        command
      ) ??
      this.commandWrites.applyPlacingAwaitedChat(
        command,
        this.splitWorkspaces.withOwnerPlacement(command, run)
      )
    )
  }

  readonly answerLayoutWrite = <T extends object>(
    request: () => Promise<T>,
    windowKey?: string
  ): Promise<T & { frameSeq: number }> =>
    this.workspaceLayoutStream.replyAfterCommit(request, windowKey)

  readonly subscribeWorkspaceLayouts: WorkspaceLayoutStream['subscribe'] = (...args) =>
    this.workspaceLayoutStream.subscribe(...args)

  /** Per-window filtered layout subscription with its own gapless sequence. */
  subscribeWorkspaceLayoutsForWindow(
    windowKey: string,
    listener: Parameters<WorkspaceLayoutStream['subscribe']>[0],
    wanted?: (key: string) => boolean
  ): ReturnType<WorkspaceLayoutStream['subscribeForWindow']> {
    return this.workspaceLayoutStream.subscribeForWindow({
      windowKey,
      shareOf: (key) =>
        windowKey === ACTIVITY_WINDOW_KEY
          ? { kind: 'all' }
          : this.deps.window.windowOwnership.shareOf(
              windowKey,
              this.deps.catalog.resolveWorkspaceIdentity(key)
            ),
      wanted,
      onEvent: listener
    })
  }

  /** Display-only copies of paired-server layouts. */
  readonly getRemoteLayoutSnapshots = (
    environmentIds?: ReadonlySet<string>
  ): Record<string, RemoteLayoutSnapshot> =>
    this.deps.host.store?.parts.remoteLayoutSnapshots?.getRemoteLayoutSnapshots?.(environmentIds) ??
    {}

  markPaneLiveTitlesDirty(ref: string): void {
    this.deps.records.terminalIdentity.handleTouches.touchInstallPty(ref)
    this.workspaceLayoutStream.markLiveTitlesDirty(ref)
  }

  hasLayoutSubscription(windowKey: string): boolean {
    return this.windowReadiness.isReady(windowKey)
  }

  onLayoutSubscriptionReady(listener: (windowKey: string) => void): () => void {
    return this.windowReadiness.onReady(listener)
  }

  noteWindowLayoutSubscriptionOpened(windowKey: string): void {
    this.windowReadiness.noteOpened(windowKey)
  }

  noteWindowLayoutSubscriptionClosed(windowKey: string): void {
    this.windowReadiness.noteClosed(windowKey)
  }

  private savedPartitionOf(key: string) {
    const hostId = this.deps.sessions.findSessionHostId(key)
    return hostId ? this.workspaceLayoutStream.readPartition(hostId) : null
  }

  private applySplitWorkspaceCommand(
    command: WindowLayoutCommand,
    run?: Pick<LayoutCommandRunOptions, 'admit' | 'visibility' | 'onApplied' | 'durable'>
  ): Promise<LayoutApplyReply> {
    const { mainSurfaces, records, ptyHost, restoredPanes } = this.deps
    return this.applyLayoutCommand(
      command,
      withClosedTabPtyCleanup(
        {
          mainSurfaces,
          ptysById: records.ptysById,
          ptyController: ptyHost.ptyController,
          getLeavesForPty: (ptyId) => records.getLeavesForPty(ptyId),
          forgetRestoredPaneStart: (ptyId) => restoredPanes().forgetRestoredPaneStart(ptyId),
          isPtyStopRequested: (ptyId) => ptyHost.isPtyStopRequested(ptyId),
          markPtyStopRequested: (ptyId) => ptyHost.markPtyStopRequested(ptyId),
          clearPtyStopRequest: (ptyId) => ptyHost.clearPtyStopRequest(ptyId)
        },
        command,
        run
      )
    )
  }
}

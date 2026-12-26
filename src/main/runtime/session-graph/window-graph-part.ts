import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraph,
  RuntimeSyncWindowGraphResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { DesktopSessionFocusRuntime } from './desktop-session-focus-runtime'
import type { WindowGraph, WindowGraphDeps } from './window-graph-contract'
import { WindowGraphInstaller } from './window-graph-installer'
import { WindowGraphLifecycle } from './window-graph-lifecycle'
import { windowGraphLifecycleHost } from './window-graph-lifecycle-wiring'
import { WindowGraphSyncReplies } from './window-graph-sync-replies'
import { connectedPtyIdsIn } from './windowless-terminal-handoff'

export class WindowGraphPart implements WindowGraph {
  readonly graphLifecycle: WindowGraphLifecycle
  private readonly desktopSessionFocus: DesktopSessionFocusRuntime
  private readonly graphSyncReplies: WindowGraphSyncReplies
  private readonly installer: WindowGraphInstaller

  constructor(private readonly deps: WindowGraphDeps) {
    this.desktopSessionFocus = new DesktopSessionFocusRuntime(deps.window.graphAuthority)
    this.graphLifecycle = new WindowGraphLifecycle(
      windowGraphLifecycleHost(deps, this.desktopSessionFocus)
    )
    this.graphSyncReplies = new WindowGraphSyncReplies({
      authority: deps.window.graphAuthority,
      projections: deps.agents.agentProjections,
      getStatus: () => deps.host.getStatus(),
      launchDraftResolutions: () =>
        deps.startupPrompts.getNativeChatLaunchDraftResolutionClientEventSnapshot(),
      senderReply: (base) => deps.tabs.agentSenderFrames.graphReply(base)
    })
    this.installer = new WindowGraphInstaller(
      deps,
      this.graphLifecycle,
      this.graphSyncReplies,
      this.desktopSessionFocus
    )
  }

  attachWindow(windowId: number): void {
    this.graphLifecycle.attachWindow(windowId)
  }

  readActiveSessionId(
    worktreeId: string,
    workspaceHost?: ExecutionHostId
  ): string | null | undefined {
    return this.desktopSessionFocus.readActiveSessionId(worktreeId, workspaceHost)
  }

  readActiveSessionFolder(worktreeId: string, workspaceHost?: ExecutionHostId): string | undefined {
    return this.desktopSessionFocus.readActiveSessionFolder(worktreeId, workspaceHost)
  }

  onActiveSessionChanged(listener: () => void): () => void {
    return this.desktopSessionFocus.onActiveSessionChanged(listener)
  }

  async syncWindowGraph(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
    options?: { includeAgentSenders?: boolean; permanentHeadless?: boolean }
  ): Promise<RuntimeSyncWindowGraphResult> {
    return this.installWindowGraph(windowId, graph, options)()
  }

  /** Installs the graph, then tells the sidebar what it changed. The returned reply reads state as of
   *  the call; main's own republish answers no one, so it never asks for one. */
  installWindowGraph(
    ...[windowId, graph, options]: Parameters<WindowGraph['installWindowGraph']>
  ): ReturnType<WindowGraph['installWindowGraph']> {
    const activity = this.deps.sidebar.sidebarFacts?.workspaceActivity
    const before = activity?.shownPanes()
    const { reply, activityDelta } = this.installer.install(windowId, graph, options)
    if (activity && before) {
      activity.graphInstalled(before, activityDelta)
    }
    return reply
  }

  /** Live PTY ids currently registered or mounted in `worktreeId`, for holder lookup when no window resolver is installed. */
  listPtyIdsForWorktree(worktreeId: string): string[] {
    return connectedPtyIdsIn(this.deps.records.ptysById, worktreeId)
  }
}

import type { AgentHookNotice } from '#shared/agent-hook-listener/configuration/agent-hook-notice'
import type {
  AgentLaunchPaneAddress,
  AgentLaunchPaneVerdict
} from '#shared/agent-launch/contracts/agent-launch-pane-verdict'
import type {
  AgentLaunchTabPublishRequest,
  AgentLaunchTabPublished
} from '#shared/agent-launch/contracts/agent-launch-tab-publication'
import type {
  RuntimeGraphStatus,
  RuntimeStatus,
  RuntimeSyncWindowGraph,
  RuntimeTerminalDriverState
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeNotifier } from '../client/events/runtime-notifier-contract'
import {
  guardDesktopSurface,
  guardWindowRelays,
  setWindowPtyRelayLists
} from '../client/events/window-relay-guard'
import { setRuntimeDesktopSurfaceGate } from '../construction/runtime-desktop-surface'
import { WindowGraphAuthority } from '../session-graph/window-graph-authority'
import { windowOwns } from '../session-tabs/person/person-workspace-target'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { RuntimeWindow, RuntimeWindowDeps } from './runtime-window-contract'
import { WindowOwnershipService } from './window-ownership'
import { createRuntimeEnvironmentTitleNames } from './runtime-environment-title-names'
import { notifyWindowOwnershipResumed } from './window-ownership-resume'
import type { WindowTarget } from './window-target'

type WindowGrids = Pick<
  RuntimeSyncWindowGraph,
  'terminalGroupGridSizes' | 'singleGroupWorkspaceGridSize'
>

export class RuntimeWindowPart implements RuntimeWindow {
  readonly environmentTitleNames = createRuntimeEnvironmentTitleNames()
  readonly graphAuthority = new WindowGraphAuthority({
    getRendererEpoch: () => this.rendererGraphEpoch,
    isFrozenForQuit: () => this.isFrozenForQuit()
  })
  readonly graphSyncCallbacks: (() => void)[] = []
  readonly windowOwnership = new WindowOwnershipService(
    {},
    { onQuitAborted: () => this.resumeAfterQuitAborted() }
  )
  notifier: RuntimeNotifier | null = null
  headlessServer = false
  terminalGroupGridSizes: WindowGrids['terminalGroupGridSizes']
  singleGroupWorkspaceGridSize: WindowGrids['singleGroupWorkspaceGridSize']

  constructor(private readonly deps: RuntimeWindowDeps) {}

  get graphStatus(): RuntimeGraphStatus {
    return this.graphAuthority.status
  }

  get authoritativeWindowId(): number | null {
    return this.graphAuthority.windowId
  }

  get rendererGraphEpoch(): number {
    return this.deps.records().terminalIdentity.rendererGraphEpoch
  }

  /** Graph readiness alone, for the small liveness probe a restarting CLI polls. */
  getGraphStatus(): RuntimeStatus['graphStatus'] {
    return this.graphStatus
  }

  hasAuthoritativeWindow(): boolean {
    return this.graphAuthority.liveWindowId() !== null
  }

  isAuthoritativeWindowLive(windowId: number | null): boolean {
    return this.graphAuthority.isWindowLive(windowId)
  }

  /** A reloading graph keeps main-created tabs; only an unavailable one cannot hold a run terminal. */
  canOpenRunTerminals(): boolean {
    return this.graphStatus !== 'unavailable'
  }

  /** The window id currently reporting a desktop view for `worktreeId`, if any. */
  windowIdReportingWorkspace(worktreeId: string): number | null {
    return this.graphAuthority.publishers.views.windowIdFor(worktreeId)
  }

  isFrozenForQuit(): boolean {
    return this.windowOwnership.isFrozenForQuit()
  }

  /** Set once at startup by a host with no desktop app. */
  markHeadlessServer(): void {
    this.headlessServer = true
  }

  recordGrids(grids: WindowGrids): void {
    this.terminalGroupGridSizes = grids.terminalGroupGridSizes
    this.singleGroupWorkspaceGridSize = grids.singleGroupWorkspaceGridSize
  }

  readonly ownerPlacementVisibilityFor = (command: WindowLayoutCommand) =>
    this.deps.layout().splitWorkspaces.withOwnerPlacement(command, undefined).visibility

  setNotifier(notifier: RuntimeNotifier | null): void {
    const lists = this.deps.browser().windowRelayLists()
    this.notifier = notifier ? guardWindowRelays(notifier, lists) : null
    setRuntimeDesktopSurfaceGate(notifier ? (surface) => guardDesktopSurface(surface, lists) : null)
    setWindowPtyRelayLists(notifier ? lists : null)
    if (notifier) {
      this.deps.projects().repositories.forkBackfill.start()
      queueMicrotask(() => this.deps.resume().retrySleptMailboxWakes())
    }
  }

  /** No window shows a teammate's own workspace, so a target there has no notifier. */
  windowNotifierFor(of: WindowTarget): RuntimeNotifier | null {
    return windowOwns(this.deps.records().tabWorkspaceOf(of)) ? this.notifier : null
  }

  notifyWindowOfTerminalDriver(ptyId: string, next: RuntimeTerminalDriverState): void {
    if (this.deps.records().isOwnerPtyId(ptyId)) {
      this.notifier?.terminalDriverChanged(ptyId, next)
    }
  }

  /** The CLI hooks notice, for the window showing this terminal. */
  readonly sendAgentHookNotice = (ptyId: string, notice: AgentHookNotice): void => {
    this.notifier?.agentHookNotice(ptyId, notice)
  }

  /** Publish before spawn when a window owns the layout; otherwise return null. */
  readonly publishAgentLaunchTab = (
    request: Omit<AgentLaunchTabPublishRequest, 'requestId'>
  ): Promise<AgentLaunchTabPublished> | null =>
    this.hasAuthoritativeWindow()
      ? (this.windowNotifierFor(request.worktreeId)?.publishAgentLaunchTab(request) ?? null)
      : null

  reportAgentLaunchPaneVerdict(
    pane: AgentLaunchPaneAddress,
    verdict: AgentLaunchPaneVerdict
  ): void {
    this.notifier?.agentLaunchPaneVerdict({ ...pane, verdict })
  }

  private resumeAfterQuitAborted(): void {
    const { key, mainSurfaces, layout, graph } = this.deps
    notifyWindowOwnershipResumed(key)
    layout().workspaceLayoutStream.resumeAfterQuitAborted()
    mainSurfaces.resumeAfterQuitAborted()
    graph().graphLifecycle.headlessFallback.restoreIfDetached()
  }
}

import type {
  AgentLaunchPaneAddress,
  AgentLaunchPaneVerdict
} from '#shared/agent-launch/contracts/agent-launch-pane-verdict'
import type {
  RuntimeGraphStatus,
  RuntimeSyncWindowGraph,
  RuntimeTerminalDriverState
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LayoutClientVisibility } from '#shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { AgentResume } from '../agent-session/lifecycle/agent-resume-contract'
import type { RuntimeBrowser } from '../browser/runtime-browser-contract'
import type { RuntimeNotifier } from '../client/events/runtime-notifier-contract'
import type { MainSurfaces } from '../terminal/surface/main-surfaces-contract'
import type { RuntimeKey } from '../construction/runtime-key'
import type { WindowTarget } from './window-target'
import type { Late } from '../parts/late'
import type { RuntimeProjects } from '../repositories/runtime-projects-contract'
import type { WindowGraphAuthority } from '../session-graph/window-graph-authority'
import type { WindowGraph } from '../session-graph/window-graph-contract'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { WorkspaceLayouts } from '../workspace-layout/workspace-layouts-contract'
import type { WindowOwnershipService } from './window-ownership'

/** Which window is in charge, what it shows, and how to notify it. */
export type RuntimeWindow = {
  readonly graphAuthority: WindowGraphAuthority
  readonly graphStatus: RuntimeGraphStatus
  readonly authoritativeWindowId: number | null
  /** One-shot and standing callbacks run after every graph install, in order. */
  readonly graphSyncCallbacks: (() => void)[]
  readonly notifier: RuntimeNotifier | null
  readonly rendererGraphEpoch: number
  readonly headlessServer: boolean
  readonly windowOwnership: WindowOwnershipService
  readonly ownerPlacementVisibilityFor: (
    command: WindowLayoutCommand
  ) => LayoutClientVisibility | undefined
  readonly terminalGroupGridSizes: RuntimeSyncWindowGraph['terminalGroupGridSizes']
  readonly singleGroupWorkspaceGridSize: RuntimeSyncWindowGraph['singleGroupWorkspaceGridSize']

  hasAuthoritativeWindow(): boolean
  /** The window hears of a terminal's driver only for a terminal it shows. */
  notifyWindowOfTerminalDriver(ptyId: string, next: RuntimeTerminalDriverState): void
  windowNotifierFor(of: WindowTarget): RuntimeNotifier | null
  isFrozenForQuit(): boolean
  /** Retain final verdicts, clear settled ones, and remove withdrawn panes without removing split siblings. */
  reportAgentLaunchPaneVerdict(pane: AgentLaunchPaneAddress, verdict: AgentLaunchPaneVerdict): void
  recordGrids(
    grids: Pick<RuntimeSyncWindowGraph, 'terminalGroupGridSizes' | 'singleGroupWorkspaceGridSize'>
  ): void
}

export type RuntimeWindowDeps = {
  mainSurfaces: MainSurfaces
  /** `RuntimeHost.key`, passed in because the host is built later. */
  key: RuntimeKey

  records: Late<TerminalRecords, 'isOwnerPtyId' | 'tabWorkspaceOf' | 'terminalIdentity'>
  browser: Late<RuntimeBrowser, 'windowRelayLists'>
  layout: Late<WorkspaceLayouts, 'splitWorkspaces' | 'workspaceLayoutStream'>
  resume: Late<AgentResume, 'retrySleptMailboxWakes'>
  projects: Late<RuntimeProjects, 'repositories'>
  graph: Late<WindowGraph, 'graphLifecycle'>
}

/** What the runtime service offers its callers from here. */
export const RUNTIME_WINDOW_API = [
  'canOpenRunTerminals',
  'getGraphStatus',
  'graphAuthority',
  'isAuthoritativeWindowLive',
  'markHeadlessServer',
  'publishAgentLaunchTab',
  'reportAgentLaunchPaneVerdict',
  'sendAgentHookNotice',
  'setNotifier',
  'windowIdReportingWorkspace',
  'windowOwnership'
] as const

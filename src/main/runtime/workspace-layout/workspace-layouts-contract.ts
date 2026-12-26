import type { LayoutApplyReply } from '#shared/workspace-layout/workspace-layout-command-types'
import type { AgentResume } from '../agent-session/lifecycle/agent-resume-contract'
import type { RuntimeBrowser } from '../browser/runtime-browser-contract'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { RuntimeOrchestration } from '../orchestration/runtime-orchestration-contract'
import type { Late } from '../parts/late'
import type { PaneRestarts } from '../session-lifecycle/pane-restarts-contract'
import type { RestoredPanes } from '../session-lifecycle/restored-panes-contract'
import type { SessionTabEdits } from '../session-tabs/session-tab-edits-contract'
import type { TerminalLaunches } from '../terminal/launch/terminal-launches-contract'
import type {
  RuntimeLayoutApplyRun,
  WindowLayoutCommand
} from '../terminal/layout/runtime-layout-apply'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { TerminalQueries } from '../terminal/query/terminal-queries-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { TerminalStops } from '../terminal/stop/terminal-stops-contract'
import type { MainSurfaces } from '../terminal/surface/main-surfaces-contract'
import type { LayoutStreamSubscription } from '../terminal/surface/remote-layout-subscription-pool'
import type { LayoutListener } from '../terminal/surface/window-layout-subscription-pool'
import type {
  WorkspaceLayoutReads,
  WorkspaceLayoutStream
} from '../terminal/surface/workspace-layout-stream'
import type { RuntimeSplitWorkspaces } from '../window-ownership/runtime-split-workspace-layout'
import type { RuntimeWindow } from '../window-ownership/runtime-window-contract'
import type { WorkspaceLookups } from '../workspaces/catalog/workspace-lookups-contract'
import type { SavedSessions } from '../workspaces/session-hosts/saved-sessions-contract'
import type { RemoteServerLayoutManager } from './remote-server-layout-client'

/** The layout of each workspace and the commands that change it. */
export type WorkspaceLayouts = {
  readonly remoteServerLayouts: RemoteServerLayoutManager
  /** Split workspaces in main: layout reads, `layout.apply` shares, command routing across owners and placement. */
  readonly splitWorkspaces: RuntimeSplitWorkspaces
  /** Read-only layout stream; layout.subscribe is not advertised yet. */
  readonly subscribeWorkspaceLayouts: (
    listener: LayoutListener,
    options?: {
      remote?: boolean
    }
  ) => LayoutStreamSubscription
  /** Current main-owned layout projection, independent of window availability. */
  readonly workspaceLayoutReads: WorkspaceLayoutReads
  /** Answers a layout-changing request once the writes it queued commit, naming the frame that shows them. */
  readonly answerLayoutWrite: <T extends object>(
    request: () => Promise<T>,
    windowKey?: string
  ) => Promise<
    T & {
      frameSeq: number
    }
  >
  readonly workspaceLayoutStream: WorkspaceLayoutStream

  /** Apply a window command; on a split workspace it is routed across owners and placement follows the owner. */
  applyLayoutCommand(
    command: WindowLayoutCommand,
    run?: RuntimeLayoutApplyRun
  ): Promise<LayoutApplyReply>
  markPaneLiveTitlesDirty(ref: string): void
}

export type WorkspaceLayoutsDeps = {
  orchestration: RuntimeOrchestration
  mainSurfaces: MainSurfaces
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  catalog: WorkspaceLookups
  ptyHost: PtyHost
  sessions: SavedSessions
  browser: RuntimeBrowser

  queries: Late<TerminalQueries, 'restoredTerminals'>
  tabEdits: Late<SessionTabEdits, 'closedTabReopenHost'>
  restoredPanes: Late<
    RestoredPanes,
    'forgetRestoredPaneStart' | 'paneStarter' | 'startLayoutCommandPane'
  >
  launches: Late<TerminalLaunches, 'awaitsAgentTab' | 'noteAgentTabOpened'>
  resume: Late<AgentResume, 'inResumeRecordOrder'>
  restarts: Late<
    PaneRestarts,
    'isPaneReplacing' | 'movePaneLaunchFacts' | 'pendingPaneMove' | 'restartWindowsCodexPane'
  >
  stops: Late<TerminalStops, 'stopLayoutCommandTerminals'>
}

/** What the runtime service offers its callers from here. */
export const WORKSPACE_LAYOUTS_API = [
  'answerLayoutWrite',
  'applyLayoutCommand',
  'getRemoteLayoutSnapshots',
  'hasLayoutSubscription',
  'noteWindowLayoutSubscriptionClosed',
  'noteWindowLayoutSubscriptionOpened',
  'onLayoutSubscriptionReady',
  'remoteServerLayouts',
  'splitWorkspaces',
  'subscribeWorkspaceLayouts',
  'subscribeWorkspaceLayoutsForWindow',
  'workspaceLayoutReads'
] as const

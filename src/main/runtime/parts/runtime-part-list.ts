import type { MainSurfacesPart } from '../terminal/surface/main-surfaces-part'
import type { RuntimeWindowPart } from '../window-ownership/runtime-window-part'
import type { RuntimeHostPart } from '../construction/runtime-host-part'
import type { RuntimeOrchestrationPart } from '../orchestration/runtime-orchestration-part'
import type { TerminalRecordsPart } from '../terminal/records/terminal-records-part'
import type { WorkspaceLookupsPart } from '../workspaces/catalog/workspace-lookups-part'
import type { RuntimeEventsPart } from '../events/runtime-events-part'
import type { PtyHostPart } from '../terminal/lifecycle/pty-host-part'
import type { PtyBudgetCoveragePart } from '../terminal/lifecycle/pty-budget-coverage-part'
import type { SavedSessionsPart } from '../workspaces/session-hosts/saved-sessions-part'
import type { TerminalOutputPart } from '../terminal/output/terminal-output-part'
import type { HeadlessScreensPart } from '../terminal/output/headless-screens-part'
import type { PaneAgentsPart } from '../agent-session/status/pane-agents-part'
import type { TerminalViewsPart } from '../terminal/view/terminal-views-part'
import type { TerminalInputPart } from '../terminal/input/terminal-input-part'
import type { RuntimeBotsPart } from '../agent-session/runtime-bots-part'
import type { PhoneAlertsPart } from '../push/notifications/phone-alerts-part'
import type { AgentMailPart } from '../orchestration/mailbox/agent-mail-part'
import type { RuntimeBrowserPart } from '../browser/runtime-browser-part'
import type { WorkspaceLayoutsPart } from '../workspace-layout/workspace-layouts-part'
import type { SessionTabListsPart } from '../session-tabs/publication/session-tab-lists-part'
import type { TerminalQueriesPart } from '../terminal/query/terminal-queries-part'
import type { SessionTabEditsPart } from '../session-tabs/session-tab-edits-part'
import type { StructuredChatHostPart } from '../session-tabs/chat/structured-chat-host-part'
import type { ChatTabsPart } from '../session-tabs/chat/chat-tabs-part'
import type { SessionTabClosingPart } from '../session-lifecycle/close/session-tab-closing-part'
import type { RestoredPanesPart } from '../session-lifecycle/restored-panes-part'
import type { StartupPromptsPart } from '../workspaces/startup/startup-prompts-part'
import type { TerminalLaunchesPart } from '../terminal/launch/terminal-launches-part'
import type { AgentResumePart } from '../agent-session/lifecycle/agent-resume-part'
import type { MobileTerminalsPart } from '../terminal/launch/mobile-terminals-part'
import type { PaneRestartsPart } from '../session-lifecycle/pane-restarts-part'
import type { TerminalStopsPart } from '../terminal/stop/terminal-stops-part'
import type { RuntimeCommandsPart } from '../construction/runtime-commands-part'
import type { AgentWorkersPart } from '../orchestration/workers/agent-workers-part'
import type { WorkerRecoveryPart } from '../orchestration/workers/worker-recovery-part'
import type { AgentUsageLimitsPart } from '../agent-session/agent-usage-limits-part'
import type { CrewActivityPart } from '../orchestration/crew/crew-activity-part'
import type { WorkspaceRemovalPart } from '../workspaces/removal/workspace-removal-part'
import type { RuntimeProjectsPart } from '../repositories/runtime-projects-part'
import type { RuntimeWorkspacesPart } from '../workspaces/runtime-workspaces-part'
import type { WorkspaceOverviewPart } from '../workspaces/process-listing/workspace-overview-part'
import type { HostMovesPart } from '../hosts/host-moves-part'
import type { SidebarInputsPart } from '../sidebar-inputs/sidebar-inputs-part'
import type { WorkspaceCreationsPart } from '../workspaces/creation/workspace-creations-part'
import type { PtyOutputIngestionPart } from '../terminal/output/pty-output-ingestion-part'
import type { PtyPruningPart } from '../terminal/lifecycle/pty-pruning-part'
import type { PtyEndingPart } from '../terminal/lifecycle/pty-ending-part'
import type { PtyRegistryPart } from '../terminal/lifecycle/pty-registry-part'
import type { PtyExitsPart } from '../terminal/lifecycle/pty-exits-part'
import type { WindowGraphPart } from '../session-graph/window-graph-part'

/** Every part of the runtime, in the order they are built. */
export type RuntimeParts = {
  // ground
  /** The terminal panes main publishes from the saved layouts, with or without a window. */
  readonly mainSurfaces: MainSurfacesPart
  /** Which window is in charge, what it shows, and how to notify it. */
  readonly window: RuntimeWindowPart
  /** The store, the inputs, and what identifies this runtime. */
  readonly host: RuntimeHostPart
  /** The orchestration database, its federation, and the authority of restored terminals. */
  readonly orchestration: RuntimeOrchestrationPart
  /** The PTY, leaf and tab records, and the handles that name them. */
  readonly records: TerminalRecordsPart
  /** Resolves repositories, worktrees and workspace selectors. */
  readonly catalog: WorkspaceLookupsPart
  /** The client event bus and the change notices sent on it. */
  readonly events: RuntimeEventsPart

  // terminals
  /** The connection to whatever runs the terminals, and whether each PTY is alive. */
  readonly ptyHost: PtyHostPart
  /** The terminals and workers a bot's daily budget cannot meter. */
  readonly budgetCoverage: PtyBudgetCoveragePart
  /** The saved session of each workspace and the host partition that holds it. */
  readonly sessions: SavedSessionsPart
  /** Output positions, stream scanners and what is published from output. */
  readonly output: TerminalOutputPart
  /** Main's own model of every terminal screen. */
  readonly screens: HeadlessScreensPart
  /** Which agent runs in each pane and what it is doing. */
  readonly agents: PaneAgentsPart
  /** Who watches a terminal, who drives it, and what size it has. */
  readonly views: TerminalViewsPart
  /** Waits, prompt writes, input holds and turn stops. */
  readonly input: TerminalInputPart

  // conversations
  /** The bots, their chats, and the hooks other parts call for them. */
  readonly bots: RuntimeBotsPart
  /** Tells phones when a terminal's agent finishes or needs its person. */
  readonly phoneAlerts: PhoneAlertsPart
  /** Delivers orchestration mail into terminals and chats. */
  readonly mail: AgentMailPart

  // tabs
  /** Browser pages, their rows, and the hosts that run them. */
  readonly browser: RuntimeBrowserPart
  /** The layout of each workspace and the commands that change it. */
  readonly layout: WorkspaceLayoutsPart
  /** The published tab list of each workspace. */
  readonly tabs: SessionTabListsPart
  /** List, show, read, resolve, rename and focus terminals. */
  readonly queries: TerminalQueriesPart
  /** Activate, move and reopen tabs. */
  readonly tabEdits: SessionTabEditsPart
  /** Starts the structured chat host and answers what an agent supports. */
  readonly chatHost: StructuredChatHostPart
  /** The tabs that show structured chats, and restoring them. */
  readonly chats: ChatTabsPart
  /** Closes tabs and panes, and retires the surfaces they leave. */
  readonly tabClose: SessionTabClosingPart

  // launches
  /** Starts the terminals of panes that came back without one. */
  readonly restoredPanes: RestoredPanesPart
  /** Puts the first prompt or draft into a terminal that just started. */
  readonly startupPrompts: StartupPromptsPart
  /** Creates and splits terminals, and records how each was launched. */
  readonly launches: TerminalLaunchesPart
  /** Agents asleep in their panes, and waking them. */
  readonly resume: AgentResumePart
  /** Creates terminals for tab lists that no window lays out. */
  readonly mobileTerminals: MobileTerminalsPart
  /** Restarts an agent in the pane it already has. */
  readonly restarts: PaneRestartsPart

  // work
  /** Stops and sleeps terminals, one or a whole workspace. */
  readonly stops: TerminalStopsPart
  /** The file, git, review, account and skill commands. */
  readonly commands: RuntimeCommandsPart
  /** Worker approvals, exits, turn stops and release. */
  readonly workers: AgentWorkersPart
  /** Finds and resumes workers after a restart. */
  readonly recovery: WorkerRecoveryPart
  /** Moves panes between accounts when one reaches its limit. */
  readonly usageLimits: AgentUsageLimitsPart
  /** What a crew sees of its workers, and restored worker mail. */
  readonly crew: CrewActivityPart
  /** Removes a workspace and everything kept for it. */
  readonly workspaceRemoval: WorkspaceRemovalPart
  /** Repositories, project groups and worktree lineage. */
  readonly projects: RuntimeProjectsPart
  /** Workspace metadata, sleep, base branches and removal requests. */
  readonly workspaces: RuntimeWorkspacesPart
  /** The list of every workspace with what runs in it. No other part calls it. */
  readonly overview: WorkspaceOverviewPart
  /** Moves workspaces and their terminals to another host. */
  readonly hostMoves: HostMovesPart
  /** The rows and activity facts behind the sidebar; most are null with its switch off. */
  readonly sidebar: SidebarInputsPart
  /** Creates worktrees and folder workspaces, with their first terminals. */
  readonly workspaceCreation: WorkspaceCreationsPart

  // sequences
  /** Takes each chunk of terminal output through every step, in order. */
  readonly ingestion: PtyOutputIngestionPart
  /** Forgets what is kept for a PTY that is gone or replaced. */
  readonly pruning: PtyPruningPart
  /** Everything that happens when a terminal's process ends, in order. */
  readonly ending: PtyEndingPart
  /** Registers PTYs and keeps their records in step with the host's inventory. */
  readonly registry: PtyRegistryPart
  /** The entry point for a process exit: ends the PTY, then refreshes what showed it. */
  readonly exits: PtyExitsPart
  /** Installs the graph of tabs and panes a window reports. */
  readonly graph: WindowGraphPart
}

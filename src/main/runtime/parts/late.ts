import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { RuntimeEvents } from '../events/runtime-events-contract'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { SavedSessions } from '../workspaces/session-hosts/saved-sessions-contract'
import type { TerminalOutput } from '../terminal/output/terminal-output-contract'
import type { HeadlessScreens } from '../terminal/output/headless-screens-contract'
import type { PaneAgents } from '../agent-session/status/pane-agents-contract'
import type { TerminalViews } from '../terminal/view/terminal-views-contract'
import type { TerminalInput } from '../terminal/input/terminal-input-contract'
import type { RuntimeBots } from '../agent-session/runtime-bots-contract'
import type { AgentMail } from '../orchestration/mailbox/agent-mail-contract'
import type { RuntimeBrowser } from '../browser/runtime-browser-contract'
import type { WorkspaceLayouts } from '../workspace-layout/workspace-layouts-contract'
import type { SessionTabLists } from '../session-tabs/publication/session-tab-lists-contract'
import type { TerminalQueries } from '../terminal/query/terminal-queries-contract'
import type { SessionTabEdits } from '../session-tabs/session-tab-edits-contract'
import type { StructuredChatHost } from '../session-tabs/chat/structured-chat-host-contract'
import type { ChatTabs } from '../session-tabs/chat/chat-tabs-contract'
import type { RestoredPanes } from '../session-lifecycle/restored-panes-contract'
import type { StartupPrompts } from '../workspaces/startup/startup-prompts-contract'
import type { TerminalLaunches } from '../terminal/launch/terminal-launches-contract'
import type { AgentResume } from '../agent-session/lifecycle/agent-resume-contract'
import type { MobileTerminals } from '../terminal/launch/mobile-terminals-contract'
import type { PaneRestarts } from '../session-lifecycle/pane-restarts-contract'
import type { TerminalStops } from '../terminal/stop/terminal-stops-contract'
import type { RuntimeCommands } from '../construction/runtime-commands-contract'
import type { AgentWorkers } from '../orchestration/workers/agent-workers-contract'
import type { WorkerRecovery } from '../orchestration/workers/worker-recovery-contract'
import type { AgentUsageLimits } from '../agent-session/agent-usage-limits-contract'
import type { CrewActivity } from '../orchestration/crew/crew-activity-contract'
import type { WorkspaceRemoval } from '../workspaces/removal/workspace-removal-contract'
import type { RuntimeProjects } from '../repositories/runtime-projects-contract'
import type { RuntimeWorkspaces } from '../workspaces/runtime-workspaces-contract'
import type { SidebarInputs } from '../sidebar-inputs/sidebar-inputs-contract'
import type { WorkspaceCreations } from '../workspaces/creation/workspace-creations-contract'
import type { PtyOutputIngestion } from '../terminal/output/pty-output-ingestion-contract'
import type { PtyPruning } from '../terminal/lifecycle/pty-pruning-contract'
import type { PtyRegistry } from '../terminal/lifecycle/pty-registry-contract'
import type { PtyExits } from '../terminal/lifecycle/pty-exits-contract'
import type { WindowGraph } from '../session-graph/window-graph-contract'

/** A part built after the one that names it, limited to the members that one calls. Never call it while building. */
export type Late<Part, Member extends keyof Part> = () => Pick<Part, Member>

/** Every part that an earlier one calls back into. */
export type LateParts = {
  records: () => TerminalRecords
  events: () => RuntimeEvents
  ptyHost: () => PtyHost
  sessions: () => SavedSessions
  output: () => TerminalOutput
  screens: () => HeadlessScreens
  agents: () => PaneAgents
  views: () => TerminalViews
  input: () => TerminalInput
  bots: () => RuntimeBots
  mail: () => AgentMail
  browser: () => RuntimeBrowser
  layout: () => WorkspaceLayouts
  tabs: () => SessionTabLists
  queries: () => TerminalQueries
  tabEdits: () => SessionTabEdits
  chatHost: () => StructuredChatHost
  chats: () => ChatTabs
  restoredPanes: () => RestoredPanes
  startupPrompts: () => StartupPrompts
  launches: () => TerminalLaunches
  resume: () => AgentResume
  mobileTerminals: () => MobileTerminals
  restarts: () => PaneRestarts
  stops: () => TerminalStops
  commands: () => RuntimeCommands
  workers: () => AgentWorkers
  recovery: () => WorkerRecovery
  usageLimits: () => AgentUsageLimits
  crew: () => CrewActivity
  workspaceRemoval: () => WorkspaceRemoval
  projects: () => RuntimeProjects
  workspaces: () => RuntimeWorkspaces
  sidebar: () => SidebarInputs
  workspaceCreation: () => WorkspaceCreations
  ingestion: () => PtyOutputIngestion
  pruning: () => PtyPruning
  registry: () => PtyRegistry
  exits: () => PtyExits
  graph: () => WindowGraph
}

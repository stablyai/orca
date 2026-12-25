import type { RuntimeWindow, RuntimeWindowDeps } from '../window-ownership/runtime-window-contract'
import type { RuntimeHost, RuntimeHostDeps } from '../construction/runtime-host-contract'
import type {
  RuntimeOrchestration,
  RuntimeOrchestrationDeps
} from '../orchestration/runtime-orchestration-contract'
import type {
  TerminalRecords,
  TerminalRecordsDeps
} from '../terminal/records/terminal-records-contract'
import type {
  WorkspaceLookups,
  WorkspaceLookupsDeps
} from '../workspaces/catalog/workspace-lookups-contract'
import type { RuntimeEvents, RuntimeEventsDeps } from '../events/runtime-events-contract'
import type { PtyHost, PtyHostDeps } from '../terminal/lifecycle/pty-host-contract'
import type {
  SavedSessions,
  SavedSessionsDeps
} from '../workspaces/session-hosts/saved-sessions-contract'
import type {
  TerminalOutput,
  TerminalOutputDeps
} from '../terminal/output/terminal-output-contract'
import type {
  HeadlessScreens,
  HeadlessScreensDeps
} from '../terminal/output/headless-screens-contract'
import type { PaneAgents, PaneAgentsDeps } from '../agent-session/status/pane-agents-contract'
import type { TerminalInput, TerminalInputDeps } from '../terminal/input/terminal-input-contract'
import type { RuntimeBots, RuntimeBotsDeps } from '../agent-session/runtime-bots-contract'
import type { PhoneAlerts, PhoneAlertsDeps } from '../push/notifications/phone-alerts-contract'
import type { AgentMail, AgentMailDeps } from '../orchestration/mailbox/agent-mail-contract'
import type { RuntimeBrowser, RuntimeBrowserDeps } from '../browser/runtime-browser-contract'
import type {
  WorkspaceLayouts,
  WorkspaceLayoutsDeps
} from '../workspace-layout/workspace-layouts-contract'
import type {
  SessionTabLists,
  SessionTabListsDeps
} from '../session-tabs/publication/session-tab-lists-contract'
import type {
  TerminalQueries,
  TerminalQueriesDeps
} from '../terminal/query/terminal-queries-contract'
import type {
  SessionTabEdits,
  SessionTabEditsDeps
} from '../session-tabs/session-tab-edits-contract'
import type {
  StructuredChatHost,
  StructuredChatHostDeps
} from '../session-tabs/chat/structured-chat-host-contract'
import type { ChatTabs, ChatTabsDeps } from '../session-tabs/chat/chat-tabs-contract'
import type {
  SessionTabClosing,
  SessionTabClosingDeps
} from '../session-lifecycle/close/session-tab-closing-contract'
import type { RestoredPanes, RestoredPanesDeps } from '../session-lifecycle/restored-panes-contract'
import type {
  StartupPrompts,
  StartupPromptsDeps
} from '../workspaces/startup/startup-prompts-contract'
import type {
  TerminalLaunches,
  TerminalLaunchesDeps
} from '../terminal/launch/terminal-launches-contract'
import type { AgentResume, AgentResumeDeps } from '../agent-session/lifecycle/agent-resume-contract'
import type {
  MobileTerminals,
  MobileTerminalsDeps
} from '../terminal/launch/mobile-terminals-contract'
import type { PaneRestarts, PaneRestartsDeps } from '../session-lifecycle/pane-restarts-contract'
import type { TerminalStops, TerminalStopsDeps } from '../terminal/stop/terminal-stops-contract'
import type {
  RuntimeCommands,
  RuntimeCommandsDeps
} from '../construction/runtime-commands-contract'
import type {
  AgentWorkers,
  AgentWorkersDeps
} from '../orchestration/workers/agent-workers-contract'
import type {
  WorkerRecovery,
  WorkerRecoveryDeps
} from '../orchestration/workers/worker-recovery-contract'
import type {
  AgentUsageLimits,
  AgentUsageLimitsDeps
} from '../agent-session/agent-usage-limits-contract'
import type { CrewActivity, CrewActivityDeps } from '../orchestration/crew/crew-activity-contract'
import type {
  WorkspaceRemoval,
  WorkspaceRemovalDeps
} from '../workspaces/removal/workspace-removal-contract'
import type {
  RuntimeProjects,
  RuntimeProjectsDeps
} from '../repositories/runtime-projects-contract'
import type {
  RuntimeWorkspaces,
  RuntimeWorkspacesDeps
} from '../workspaces/runtime-workspaces-contract'
import type {
  WorkspaceOverview,
  WorkspaceOverviewDeps
} from '../workspaces/process-listing/workspace-overview-contract'
import type { HostMoves, HostMovesDeps } from '../hosts/host-moves-contract'
import type { SidebarInputs, SidebarInputsDeps } from '../sidebar-inputs/sidebar-inputs-contract'
import type {
  WorkspaceCreations,
  WorkspaceCreationsDeps
} from '../workspaces/creation/workspace-creations-contract'
import type {
  PtyOutputIngestion,
  PtyOutputIngestionDeps
} from '../terminal/output/pty-output-ingestion-contract'
import type { PtyPruning, PtyPruningDeps } from '../terminal/lifecycle/pty-pruning-contract'
import type { PtyEnding, PtyEndingDeps } from '../terminal/lifecycle/pty-ending-contract'
import type { PtyRegistry, PtyRegistryDeps } from '../terminal/lifecycle/pty-registry-contract'
import type { PtyExits, PtyExitsDeps } from '../terminal/lifecycle/pty-exits-contract'
import type { WindowGraph, WindowGraphDeps } from '../session-graph/window-graph-contract'

// Stands in for the parts not written yet, so the parts files type check. Goes away with the last of them.
function unbuilt<Part, Deps>(name: string): new (deps: Deps) => Part {
  return class {
    constructor() {
      throw new Error(`${name} is not built yet`)
    }
  } as unknown as new (deps: Deps) => Part
}

export const RuntimeWindowPart = unbuilt<RuntimeWindow, RuntimeWindowDeps>('RuntimeWindow')
export const RuntimeHostPart = unbuilt<RuntimeHost, RuntimeHostDeps>('RuntimeHost')
export const RuntimeOrchestrationPart = unbuilt<RuntimeOrchestration, RuntimeOrchestrationDeps>(
  'RuntimeOrchestration'
)
export const TerminalRecordsPart = unbuilt<TerminalRecords, TerminalRecordsDeps>('TerminalRecords')
export const WorkspaceLookupsPart = unbuilt<WorkspaceLookups, WorkspaceLookupsDeps>(
  'WorkspaceLookups'
)
export const RuntimeEventsPart = unbuilt<RuntimeEvents, RuntimeEventsDeps>('RuntimeEvents')
export const PtyHostPart = unbuilt<PtyHost, PtyHostDeps>('PtyHost')
export const SavedSessionsPart = unbuilt<SavedSessions, SavedSessionsDeps>('SavedSessions')
export const TerminalOutputPart = unbuilt<TerminalOutput, TerminalOutputDeps>('TerminalOutput')
export const HeadlessScreensPart = unbuilt<HeadlessScreens, HeadlessScreensDeps>('HeadlessScreens')
export const PaneAgentsPart = unbuilt<PaneAgents, PaneAgentsDeps>('PaneAgents')
export const TerminalInputPart = unbuilt<TerminalInput, TerminalInputDeps>('TerminalInput')
export const RuntimeBotsPart = unbuilt<RuntimeBots, RuntimeBotsDeps>('RuntimeBots')
export const PhoneAlertsPart = unbuilt<PhoneAlerts, PhoneAlertsDeps>('PhoneAlerts')
export const AgentMailPart = unbuilt<AgentMail, AgentMailDeps>('AgentMail')
export const RuntimeBrowserPart = unbuilt<RuntimeBrowser, RuntimeBrowserDeps>('RuntimeBrowser')
export const WorkspaceLayoutsPart = unbuilt<WorkspaceLayouts, WorkspaceLayoutsDeps>(
  'WorkspaceLayouts'
)
export const SessionTabListsPart = unbuilt<SessionTabLists, SessionTabListsDeps>('SessionTabLists')
export const TerminalQueriesPart = unbuilt<TerminalQueries, TerminalQueriesDeps>('TerminalQueries')
export const SessionTabEditsPart = unbuilt<SessionTabEdits, SessionTabEditsDeps>('SessionTabEdits')
export const StructuredChatHostPart = unbuilt<StructuredChatHost, StructuredChatHostDeps>(
  'StructuredChatHost'
)
export const ChatTabsPart = unbuilt<ChatTabs, ChatTabsDeps>('ChatTabs')
export const SessionTabClosingPart = unbuilt<SessionTabClosing, SessionTabClosingDeps>(
  'SessionTabClosing'
)
export const RestoredPanesPart = unbuilt<RestoredPanes, RestoredPanesDeps>('RestoredPanes')
export const StartupPromptsPart = unbuilt<StartupPrompts, StartupPromptsDeps>('StartupPrompts')
export const TerminalLaunchesPart = unbuilt<TerminalLaunches, TerminalLaunchesDeps>(
  'TerminalLaunches'
)
export const AgentResumePart = unbuilt<AgentResume, AgentResumeDeps>('AgentResume')
export const MobileTerminalsPart = unbuilt<MobileTerminals, MobileTerminalsDeps>('MobileTerminals')
export const PaneRestartsPart = unbuilt<PaneRestarts, PaneRestartsDeps>('PaneRestarts')
export const TerminalStopsPart = unbuilt<TerminalStops, TerminalStopsDeps>('TerminalStops')
export const RuntimeCommandsPart = unbuilt<RuntimeCommands, RuntimeCommandsDeps>('RuntimeCommands')
export const AgentWorkersPart = unbuilt<AgentWorkers, AgentWorkersDeps>('AgentWorkers')
export const WorkerRecoveryPart = unbuilt<WorkerRecovery, WorkerRecoveryDeps>('WorkerRecovery')
export const AgentUsageLimitsPart = unbuilt<AgentUsageLimits, AgentUsageLimitsDeps>(
  'AgentUsageLimits'
)
export const CrewActivityPart = unbuilt<CrewActivity, CrewActivityDeps>('CrewActivity')
export const WorkspaceRemovalPart = unbuilt<WorkspaceRemoval, WorkspaceRemovalDeps>(
  'WorkspaceRemoval'
)
export const RuntimeProjectsPart = unbuilt<RuntimeProjects, RuntimeProjectsDeps>('RuntimeProjects')
export const RuntimeWorkspacesPart = unbuilt<RuntimeWorkspaces, RuntimeWorkspacesDeps>(
  'RuntimeWorkspaces'
)
export const WorkspaceOverviewPart = unbuilt<WorkspaceOverview, WorkspaceOverviewDeps>(
  'WorkspaceOverview'
)
export const HostMovesPart = unbuilt<HostMoves, HostMovesDeps>('HostMoves')
export const SidebarInputsPart = unbuilt<SidebarInputs, SidebarInputsDeps>('SidebarInputs')
export const WorkspaceCreationsPart = unbuilt<WorkspaceCreations, WorkspaceCreationsDeps>(
  'WorkspaceCreations'
)
export const PtyOutputIngestionPart = unbuilt<PtyOutputIngestion, PtyOutputIngestionDeps>(
  'PtyOutputIngestion'
)
export const PtyPruningPart = unbuilt<PtyPruning, PtyPruningDeps>('PtyPruning')
export const PtyEndingPart = unbuilt<PtyEnding, PtyEndingDeps>('PtyEnding')
export const PtyRegistryPart = unbuilt<PtyRegistry, PtyRegistryDeps>('PtyRegistry')
export const PtyExitsPart = unbuilt<PtyExits, PtyExitsDeps>('PtyExits')
export const WindowGraphPart = unbuilt<WindowGraph, WindowGraphDeps>('WindowGraph')

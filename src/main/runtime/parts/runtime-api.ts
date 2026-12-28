import { RUNTIME_WINDOW_API } from '../window-ownership/runtime-window-contract'
import { RUNTIME_HOST_API } from '../construction/runtime-host-contract'
import { RUNTIME_ORCHESTRATION_API } from '../orchestration/runtime-orchestration-contract'
import { TERMINAL_RECORDS_API } from '../terminal/records/terminal-records-contract'
import { WORKSPACE_LOOKUPS_API } from '../workspaces/catalog/workspace-lookups-contract'
import { RUNTIME_EVENTS_API } from '../events/runtime-events-contract'
import { PTY_HOST_API } from '../terminal/lifecycle/pty-host-contract'
import { SAVED_SESSIONS_API } from '../workspaces/session-hosts/saved-sessions-contract'
import { TERMINAL_OUTPUT_API } from '../terminal/output/terminal-output-contract'
import { HEADLESS_SCREENS_API } from '../terminal/output/headless-screens-contract'
import { PANE_AGENTS_API } from '../agent-session/status/pane-agents-contract'
import { TERMINAL_VIEWS_API } from '../terminal/view/terminal-views-contract'
import { TERMINAL_INPUT_API } from '../terminal/input/terminal-input-contract'
import { RUNTIME_BOTS_API } from '../agent-session/runtime-bots-contract'
import { AGENT_MAIL_API } from '../orchestration/mailbox/agent-mail-contract'
import { RUNTIME_BROWSER_API } from '../browser/runtime-browser-contract'
import { WORKSPACE_LAYOUTS_API } from '../workspace-layout/workspace-layouts-contract'
import { SESSION_TAB_LISTS_API } from '../session-tabs/publication/session-tab-lists-contract'
import { TERMINAL_QUERIES_API } from '../terminal/query/terminal-queries-contract'
import { SESSION_TAB_EDITS_API } from '../session-tabs/session-tab-edits-contract'
import { STRUCTURED_CHAT_HOST_API } from '../session-tabs/chat/structured-chat-host-contract'
import { CHAT_TABS_API } from '../session-tabs/chat/chat-tabs-contract'
import { SESSION_TAB_CLOSING_API } from '../session-lifecycle/close/session-tab-closing-contract'
import { RESTORED_PANES_API } from '../session-lifecycle/restored-panes-contract'
import { STARTUP_PROMPTS_API } from '../workspaces/startup/startup-prompts-contract'
import { TERMINAL_LAUNCHES_API } from '../terminal/launch/terminal-launches-contract'
import { AGENT_RESUME_API } from '../agent-session/lifecycle/agent-resume-contract'
import { MOBILE_TERMINALS_API } from '../terminal/launch/mobile-terminals-contract'
import { PANE_RESTARTS_API } from '../session-lifecycle/pane-restarts-contract'
import { TERMINAL_STOPS_API } from '../terminal/stop/terminal-stops-contract'
import { RUNTIME_COMMANDS_API } from '../construction/runtime-commands-contract'
import { AGENT_WORKERS_API } from '../orchestration/workers/agent-workers-contract'
import { WORKER_RECOVERY_API } from '../orchestration/workers/worker-recovery-contract'
import { AGENT_USAGE_LIMITS_API } from '../agent-session/agent-usage-limits-contract'
import { CREW_ACTIVITY_API } from '../orchestration/crew/crew-activity-contract'
import { WORKSPACE_REMOVAL_API } from '../workspaces/removal/workspace-removal-contract'
import { RUNTIME_PROJECTS_API } from '../repositories/runtime-projects-contract'
import { RUNTIME_WORKSPACES_API } from '../workspaces/runtime-workspaces-contract'
import { WORKSPACE_OVERVIEW_API } from '../workspaces/process-listing/workspace-overview-contract'
import { HOST_MOVES_API } from '../hosts/host-moves-contract'
import { SIDEBAR_INPUTS_API } from '../sidebar-inputs/sidebar-inputs-contract'
import { WORKSPACE_CREATIONS_API } from '../workspaces/creation/workspace-creations-contract'
import { PTY_OUTPUT_INGESTION_API } from '../terminal/output/pty-output-ingestion-contract'
import { PTY_REGISTRY_API } from '../terminal/lifecycle/pty-registry-contract'
import { PTY_EXITS_API } from '../terminal/lifecycle/pty-exits-contract'
import { WINDOW_GRAPH_API } from '../session-graph/window-graph-contract'
import type { RuntimeParts } from './runtime-part-list'

/** What each part still offers by name on the service, for callers that do not name the part yet. */
export const RUNTIME_API = {
  window: RUNTIME_WINDOW_API,
  host: RUNTIME_HOST_API,
  orchestration: RUNTIME_ORCHESTRATION_API,
  records: TERMINAL_RECORDS_API,
  catalog: WORKSPACE_LOOKUPS_API,
  events: RUNTIME_EVENTS_API,
  ptyHost: PTY_HOST_API,
  sessions: SAVED_SESSIONS_API,
  output: TERMINAL_OUTPUT_API,
  screens: HEADLESS_SCREENS_API,
  agents: PANE_AGENTS_API,
  views: TERMINAL_VIEWS_API,
  input: TERMINAL_INPUT_API,
  bots: RUNTIME_BOTS_API,
  mail: AGENT_MAIL_API,
  browser: RUNTIME_BROWSER_API,
  layout: WORKSPACE_LAYOUTS_API,
  tabs: SESSION_TAB_LISTS_API,
  queries: TERMINAL_QUERIES_API,
  tabEdits: SESSION_TAB_EDITS_API,
  chatHost: STRUCTURED_CHAT_HOST_API,
  chats: CHAT_TABS_API,
  tabClose: SESSION_TAB_CLOSING_API,
  restoredPanes: RESTORED_PANES_API,
  startupPrompts: STARTUP_PROMPTS_API,
  launches: TERMINAL_LAUNCHES_API,
  resume: AGENT_RESUME_API,
  mobileTerminals: MOBILE_TERMINALS_API,
  restarts: PANE_RESTARTS_API,
  stops: TERMINAL_STOPS_API,
  commands: RUNTIME_COMMANDS_API,
  workers: AGENT_WORKERS_API,
  recovery: WORKER_RECOVERY_API,
  usageLimits: AGENT_USAGE_LIMITS_API,
  crew: CREW_ACTIVITY_API,
  workspaceRemoval: WORKSPACE_REMOVAL_API,
  projects: RUNTIME_PROJECTS_API,
  workspaces: RUNTIME_WORKSPACES_API,
  overview: WORKSPACE_OVERVIEW_API,
  hostMoves: HOST_MOVES_API,
  sidebar: SIDEBAR_INPUTS_API,
  workspaceCreation: WORKSPACE_CREATIONS_API,
  ingestion: PTY_OUTPUT_INGESTION_API,
  registry: PTY_REGISTRY_API,
  exits: PTY_EXITS_API,
  graph: WINDOW_GRAPH_API
} as const satisfies { [Name in keyof RuntimeParts]?: readonly (keyof RuntimeParts[Name])[] }

type Offered = {
  [Name in keyof typeof RUNTIME_API]: Pick<
    RuntimeParts[Name],
    Extract<(typeof RUNTIME_API)[Name][number], keyof RuntimeParts[Name]>
  >
}

type Intersection<Union> = (Union extends unknown ? (member: Union) => void : never) extends (
  all: infer All
) => void
  ? All
  : never

export type RuntimeApi = Intersection<Offered[keyof Offered]>

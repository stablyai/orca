import { RUNTIME_WINDOW_API } from '../window-ownership/runtime-window-contract'
import { RUNTIME_HOST_API } from '../construction/runtime-host-contract'
import { RUNTIME_ORCHESTRATION_API } from '../orchestration/runtime-orchestration-contract'
import { TERMINAL_RECORDS_API } from '../terminal/records/terminal-records-contract'
import { WORKSPACE_LOOKUPS_API } from '../workspaces/catalog/workspace-lookups-contract'
import { PTY_HOST_API } from '../terminal/lifecycle/pty-host-contract'
import { TERMINAL_OUTPUT_API } from '../terminal/output/terminal-output-contract'
import { PANE_AGENTS_API } from '../agent-session/status/pane-agents-contract'
import { TERMINAL_VIEWS_API } from '../terminal/view/terminal-views-contract'
import { TERMINAL_INPUT_API } from '../terminal/input/terminal-input-contract'
import { RUNTIME_BOTS_API } from '../agent-session/runtime-bots-contract'
import { AGENT_MAIL_API } from '../orchestration/mailbox/agent-mail-contract'
import { RUNTIME_BROWSER_API } from '../browser/runtime-browser-contract'
import { WORKSPACE_LAYOUTS_API } from '../workspace-layout/workspace-layouts-contract'
import { SESSION_TAB_LISTS_API } from '../session-tabs/publication/session-tab-lists-contract'
import { TERMINAL_QUERIES_API } from '../terminal/query/terminal-queries-contract'
import { STRUCTURED_CHAT_HOST_API } from '../session-tabs/chat/structured-chat-host-contract'
import { CHAT_TABS_API } from '../session-tabs/chat/chat-tabs-contract'
import { SESSION_TAB_CLOSING_API } from '../session-lifecycle/close/session-tab-closing-contract'
import { RUNTIME_COMMANDS_API } from '../construction/runtime-commands-contract'
import { AGENT_WORKERS_API } from '../orchestration/workers/agent-workers-contract'
import { RUNTIME_WORKSPACES_API } from '../workspaces/runtime-workspaces-contract'
import type { RuntimeParts } from './runtime-part-list'

/** What each part still offers by name on the service, for callers that do not name the part yet. */
export const RUNTIME_API = {
  window: RUNTIME_WINDOW_API,
  host: RUNTIME_HOST_API,
  orchestration: RUNTIME_ORCHESTRATION_API,
  records: TERMINAL_RECORDS_API,
  catalog: WORKSPACE_LOOKUPS_API,
  ptyHost: PTY_HOST_API,
  output: TERMINAL_OUTPUT_API,
  agents: PANE_AGENTS_API,
  views: TERMINAL_VIEWS_API,
  input: TERMINAL_INPUT_API,
  bots: RUNTIME_BOTS_API,
  mail: AGENT_MAIL_API,
  browser: RUNTIME_BROWSER_API,
  layout: WORKSPACE_LAYOUTS_API,
  tabs: SESSION_TAB_LISTS_API,
  queries: TERMINAL_QUERIES_API,
  chatHost: STRUCTURED_CHAT_HOST_API,
  chats: CHAT_TABS_API,
  tabClose: SESSION_TAB_CLOSING_API,
  commands: RUNTIME_COMMANDS_API,
  workers: AGENT_WORKERS_API,
  workspaces: RUNTIME_WORKSPACES_API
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

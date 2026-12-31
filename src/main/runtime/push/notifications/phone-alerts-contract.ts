import type { RuntimeBots } from '../../agent-session/runtime-bots-contract'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { TerminalAgentPhonePush } from './terminal-agent-phone-push'

/** Tells phones when a terminal's agent finishes or needs its person. */
export type PhoneAlerts = {
  readonly terminalAgentPhonePush: TerminalAgentPhonePush
}

export type PhoneAlertsDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  agents: PaneAgents
  bots: RuntimeBots
}

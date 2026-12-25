import type { RuntimeBots } from '../../agent-session/runtime-bots-contract'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { SessionTabClosing } from '../../session-lifecycle/close/session-tab-closing-contract'
import type { TerminalInput } from '../../terminal/input/terminal-input-contract'
import type { TerminalLaunches } from '../../terminal/launch/terminal-launches-contract'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { TerminalQueries } from '../../terminal/query/terminal-queries-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { AgentMail } from '../mailbox/agent-mail-contract'
import type { RuntimeOrchestration } from '../runtime-orchestration-contract'
import type { AgentWorkers } from '../workers/agent-workers-contract'

/** What a crew sees of its workers, and restored worker mail. */
export type CrewActivity = {
  bindOrchestrationReaders(db: OrchestrationDb): void
  continueRestoredWorkerMail(db: OrchestrationDb): void
}

export type CrewActivityDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  events: RuntimeEvents
  ptyHost: PtyHost
  agents: PaneAgents
  input: TerminalInput
  bots: RuntimeBots
  mail: AgentMail
  queries: TerminalQueries
  tabClose: SessionTabClosing
  launches: TerminalLaunches
  workers: AgentWorkers
}

/** What the runtime service offers its callers from here. */
export const CREW_ACTIVITY_API = [
  'claudeTeamLeads',
  'getCrewReadModelHost',
  'listAgentTasksByPaneKey',
  'readAgentOrchestrationSince',
  'setOrchestrationDb'
] as const

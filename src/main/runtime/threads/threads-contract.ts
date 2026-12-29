import type { ThreadsListResult } from '#shared/threads/thread-wire'
import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/rows/status-row-types'
import type { RuntimeBots } from '../agent-session/runtime-bots-contract'
import type { PaneAgents } from '../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { RuntimeEvents } from '../events/runtime-events-contract'
import type { AgentMail } from '../orchestration/mailbox/agent-mail-contract'
import type { RuntimeOrchestration } from '../orchestration/runtime-orchestration-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { WorkspaceLookups } from '../workspaces/catalog/workspace-lookups-contract'

/** Which threads are done or closed on this host, for every device that lists them. */
export type Threads = {
  listClosed(revision?: string): Promise<ThreadsListResult>

  chatTabHidden(sessionId: string): void
  agentEnded(row: EnrichedAgentHookEventPayload): void
  /** Starts following tab names and the saved records. */
  start(): void
}

export type ThreadsDeps = {
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  agents: PaneAgents
  bots: RuntimeBots
  mail: AgentMail
}

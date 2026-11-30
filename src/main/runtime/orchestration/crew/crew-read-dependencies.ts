import type { DispatchCreator } from '../db/dispatch-depth'
import type { TerminalIdentityReadContext } from '../../terminal/query/terminal-identity-read-context'
import type { AgentMessageSender } from '../../../../shared/agent-session/journal/agent-session-message-source'
import type { FleetAgentStatusEvidence } from '../../../../shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { AgentSessionRecordReader } from '../addressing/session-lineage/structured-session-lineage'

export type CrewNamingAssignment = { dispatchId: string; taskTitle: string }

export type CrewReadDependencies = {
  db: OrchestrationDb | null
  retainedDbExists: boolean
  hostKey: string
  records: AgentSessionRecordReader | null
  liveHandle: (handle: string) => boolean
  handleForPane: (pane: string) => string | null
  paneForHandle: (handle: string) => string | null
  name: (
    party: AgentMessageSender['party'],
    assignment: CrewNamingAssignment | undefined,
    records: AgentSessionRecordReader | null
  ) => string | null
  callerPaneForHandle?: (handle: string) => string | null
  livePaneForHandle?: (handle: string) => string | null
  processForHandle?: (handle: string) => string | null
  callerProjection?: (handle: string) => DispatchCreator
  maxDepth?: () => number
  /** Every pane's status evidence; a getter that projects the whole fleet on each read. */
  statuses: readonly FleetAgentStatusEvidence[]
  /** These panes' evidence alone, as `statuses` reads it for them. */
  statusesOfPanes?: (paneKeys: ReadonlySet<string>) => readonly FleetAgentStatusEvidence[]
  now?: number
  openIdentityRead?: (useIndexedTerminalCandidates?: boolean) => CrewIdentityRead
  openRuntimeIdentityRead?: (useIndexedTerminalCandidates?: boolean) => TerminalIdentityReadContext
}

export type CrewIdentityRead = Pick<
  CrewReadDependencies,
  | 'callerProjection'
  | 'liveHandle'
  | 'handleForPane'
  | 'paneForHandle'
  | 'processForHandle'
  | 'callerPaneForHandle'
  | 'livePaneForHandle'
  | 'name'
>

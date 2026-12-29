import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusBatchTransaction } from '@/store/slices/agent-status/contracts/agent-status-contract'
import type { AppState } from '@/store/types'
import type { createMissedAgentPanes } from './agent-status-missed-panes'
import type { AgentStatusPaneRoutingIndex } from './agent-status-pane-routing-index'

export type PendingAgentStatusEvent = {
  data: AgentStatusIpcPayload
  firstSeenAt: number
  replay: boolean
}

export type MissedAgentPanes = ReturnType<typeof createMissedAgentPanes>

export type AgentStatusApplyResult = 'applied' | 'pending' | 'dropped'

type ProjectedAgentTabTitles = {
  title: string | undefined
  identityTitle: string | undefined
}

export type AgentStatusBatchContext = {
  transaction: AgentStatusBatchTransaction
  routingIndex: AgentStatusPaneRoutingIndex
  projectedTitlesByTabId: Map<string, ProjectedAgentTabTitles>
  tabTitlesByTabId: Map<string, string>
  notificationEffects: (() => void)[]
}

export type AgentStatusBatchEvent = {
  data: AgentStatusIpcPayload
  replay?: boolean
  retry?: boolean
}

export type AgentStatusApplyOptions = {
  replay?: boolean
  retry?: boolean
  batch?: AgentStatusBatchContext
}

export type AgentStatusReadyGate = (state: AppState) => boolean

export const workspaceSessionReadyGate: AgentStatusReadyGate = (state) =>
  state.workspaceSessionReady

export type AgentStatusEventApplicatorArgs = {
  isReady?: AgentStatusReadyGate
  pendingAgentStatusEvents: PendingAgentStatusEvent[]
  transientClearWatermarkByConnectionId: Map<string, number>
  enqueuePendingAgentStatus: (data: AgentStatusIpcPayload, options?: { replay?: boolean }) => void
  missedPanes: Pick<MissedAgentPanes, 'note' | 'settled'>
}

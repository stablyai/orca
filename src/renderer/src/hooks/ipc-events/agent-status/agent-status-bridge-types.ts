import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusBatchTransaction } from '@/store/slices/agent-status/contracts/agent-status-contract'
import type { AgentStatusPaneRoutingIndex } from './agent-status-pane-routing-index'

export type UnloadedAgentStatusRecord = {
  announce: boolean
  sawWorking?: boolean
  authorityRestartId?: string
  runtimeWorktreeId?: string
}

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
  authorityRestartId?: string
  sawWorking?: boolean
}

export type AgentStatusApplyOptions = {
  replay?: boolean
  authorityRestartId?: string
  sawWorking?: boolean
  batch?: AgentStatusBatchContext
}

export type AgentStatusEventApplicatorArgs = {
  transientClearWatermarkByConnectionId: Map<string, number>
  onUnloadedPane: (data: AgentStatusIpcPayload, record: UnloadedAgentStatusRecord) => void
  onStatePushApplied: (paneKey: string) => void
}

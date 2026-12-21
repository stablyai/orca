import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionQuestionAttentionKey,
  agentSessionQuestionAttentionPrefix,
  structuredPromptNoLongerPending,
  type StructuredAttentionState
} from '../../../../shared/agent-session/view/agent-session-attention'
import type { DeliveredNotificationRecord } from './mobile-notification-dismissal-entries'
import { unscopeSharedFolderWorkspaceKey } from '../../../../shared/workspace/identity/shared-folder-workspace-id'

export type StructuredQuestionAttentionQuery = {
  scope: AgentSessionExecutionLocation
  sessionId: string
  awaitingQuestionId: string | null
}

export function reconcilePrompt(
  deliveries: readonly DeliveredNotificationRecord[],
  state: StructuredAttentionState,
  retire: (delivery: DeliveredNotificationRecord) => void
): void {
  const workspaceId = unscopeSharedFolderWorkspaceKey(state.scope.workspaceId)
  const next =
    workspaceId === state.scope.workspaceId
      ? state
      : { ...state, scope: { ...state.scope, workspaceId } }
  for (const delivery of deliveries) {
    if (structuredPromptNoLongerPending(delivery.structuredOrigin, delivery.executionHost, next)) {
      retire(delivery)
    }
  }
}

export function reconcileQuestion(
  deliveries: readonly DeliveredNotificationRecord[],
  query: StructuredQuestionAttentionQuery,
  retire: (delivery: DeliveredNotificationRecord) => void
): void {
  const { scope, sessionId, awaitingQuestionId } = query
  const activeKey =
    awaitingQuestionId === null
      ? null
      : agentSessionQuestionAttentionKey(scope, sessionId, awaitingQuestionId)
  const prefix = agentSessionQuestionAttentionPrefix(scope, sessionId)
  for (const delivery of deliveries) {
    if (delivery.notificationId.startsWith(prefix) && delivery.notificationId !== activeKey) {
      retire(delivery)
    }
  }
}

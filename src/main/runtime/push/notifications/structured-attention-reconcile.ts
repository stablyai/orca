import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionQuestionAttentionKey,
  agentSessionQuestionAttentionPrefix,
  structuredPromptNoLongerPending,
  type StructuredAttentionState
} from '../../../../shared/agent-session/view/agent-session-attention'
import { unscopeSharedFolderWorkspaceKey } from '../../../../shared/workspace/identity/shared-folder-workspace-id'
import type { DeliveredNotificationRecord } from './mobile-notification-dismissal-entries'

type RetireDelivery = (delivery: DeliveredNotificationRecord) => void

export function reconcilePrompt(
  deliveries: readonly DeliveredNotificationRecord[],
  state: StructuredAttentionState,
  retire: RetireDelivery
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
  scope: AgentSessionExecutionLocation,
  sessionId: string,
  questionId: string | null,
  retire: RetireDelivery
): void {
  const prefix = agentSessionQuestionAttentionPrefix(scope, sessionId)
  const active =
    questionId === null ? null : agentSessionQuestionAttentionKey(scope, sessionId, questionId)
  for (const delivery of deliveries) {
    if (delivery.notificationId.startsWith(prefix) && delivery.notificationId !== active) {
      retire(delivery)
    }
  }
}

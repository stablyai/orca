import { isQuietBotResult } from '#shared/bot-quiet-result'
import { isPhoneFinishSnoozed } from '../runtime/push/notifications/thread-notification-snoozes'
import { createBotLookupIndex } from '#shared/bots/core/bot-lookup-index'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import type { NotificationDispatchRequest } from '#shared/notifications/notification-settings-types'
import type { Store } from '../persistence/loading-store/store'
import { sessionRepliesInSlack } from '../external-conversations/external-conversation-links'

export function isQuietBotReply(
  request: NotificationDispatchRequest,
  isBotSession: boolean
): boolean {
  return (
    isBotSession &&
    request.agentState === 'done' &&
    (request.agentTurnOutcome === undefined || request.agentTurnOutcome === 'success') &&
    !!request.agentLastAssistantMessage &&
    isQuietBotResult(request.agentLastAssistantMessage)
  )
}

export function createNotificationChatFacts(
  store: Store,
  isBotGroupMemberSession: (id: string | null | undefined) => boolean
) {
  const botLookup = createBotLookupIndex(() => store.getBots())
  return {
    isPhoneFinishSnoozed: (request: NotificationDispatchRequest) =>
      !request.mobileDeliveredByHost &&
      request.source === 'agent-task-complete' &&
      !!request.thread &&
      !!request.paneKey &&
      !request.executionHost &&
      isPhoneFinishSnoozed(store, request.paneKey, {
        ...request.thread,
        state: request.agentState,
        agent: request.agentType,
        outcome: request.agentTurnOutcome
      }),
    repliesInSlack: (sessionId: string) => sessionRepliesInSlack(store, sessionId),
    isBotSession: (request: NotificationDispatchRequest) => {
      if (request.surface !== 'agent-session') {
        return false
      }
      const sessionId =
        request.structuredOrigin?.sessionId ??
        (request.paneKey ? chatPaneKeySessionId(request.paneKey) : null)
      return (
        isBotGroupMemberSession(sessionId) ||
        (!request.executionHost &&
          [request.structuredOrigin?.scope.workspaceId, request.worktreeId].some(
            (id) => id !== undefined && botLookup.byHome(physicalWorkspaceOf(id)) !== null
          ))
      )
    }
  }
}

import { chatPaneKeySessionId } from '../../../shared/agent-session/view/chat-pane-address'
import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import { physicalWorkspaceOf } from '../../../shared/workspace/identity/person-workspace-key'
import type { NotificationDispatchRequest } from '../../../shared/notifications/notification-settings-types'

/** True when a delivered notification belongs to a bot's chat, so dispatch skips the user's own read/mute rules. */
export function isBotSessionNotification(
  request: NotificationDispatchRequest,
  botLookup: { byHome: (workspaceId: string | null | undefined) => unknown }
): boolean {
  if (request.surface !== 'agent-session') {
    return false
  }
  const sessionId =
    request.structuredOrigin?.sessionId ??
    (request.paneKey ? chatPaneKeySessionId(request.paneKey) : null)
  if (isBotGroupMemberSession(sessionId)) {
    return true
  }
  if (request.executionHost) {
    return false
  }
  return [request.structuredOrigin?.scope.workspaceId, request.worktreeId].some(
    (id) => id !== undefined && botLookup.byHome(physicalWorkspaceOf(id)) !== null
  )
}

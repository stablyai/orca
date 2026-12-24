import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { NotificationDispatchRequest } from '../../../shared/notifications/notification-settings-types'
import { sliceAtGraphemeCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'

const SESSION_NAME_MAX_LENGTH = 40

export function notificationSessionSuffix(
  args: NotificationDispatchRequest,
  workspace: string
): string {
  const name = normalizeAgentSessionConversationName(args.desktopSessionName)
  if (
    !name ||
    name === workspace ||
    name === normalizeAgentSessionConversationName(args.worktreeLabel) ||
    name === normalizeAgentSessionConversationName(args.repoLabel)
  ) {
    return ''
  }
  const label =
    name.length > SESSION_NAME_MAX_LENGTH
      ? `${sliceAtGraphemeCodeUnitLimit(name, SESSION_NAME_MAX_LENGTH - 1)}…`
      : name
  return ` · ${label}`
}

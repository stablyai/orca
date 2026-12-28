import { isNativeLocalLocation } from '../../../../shared/execution-host/execution-host'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'

/** A local record alone is not authority: a shared Bot also holds its teammates' private chats. */
export function localPluginConversationRecord(
  host: StructuredAgentSessionHost | null,
  id: string,
  owns?: (sessionId: string) => boolean
) {
  const record = host?.deps.store.getRecord(id)
  if (
    !record ||
    !isNativeLocalLocation(record.location) ||
    isPersonWorkspaceKey(record.location.workspaceId) ||
    host?.deps.store.deletedChats.hasSession(id)
  ) {
    return null
  }
  try {
    return owns?.(id) === true ? record : null
  } catch {
    return null
  }
}

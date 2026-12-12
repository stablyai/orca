// Rename chat from a chat row: names the chat on the host that owns it, as the tab's rename does.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { supportsStructuredAgentSessionRename } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { saveStructuredChatName } from '@/runtime/native-chat/naming/structured-chat-rename'
import { normalizeAgentSessionConversationName } from '../../../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

/** True once the host saved the name. */
export async function renameOrcaChat(
  hostId: ExecutionHostId,
  sessionId: string,
  title: string
): Promise<boolean> {
  const name = normalizeAgentSessionConversationName(title)
  const target = ipcOrRuntimeTargetForHostId(hostId)
  if (name === null || !target) {
    return false
  }
  try {
    if (!(await supportsStructuredAgentSessionRename(target))) {
      toast.error(translate('chats.rename.updateHost', 'Update this host to rename chats'))
      return false
    }
    await saveStructuredChatName(target, sessionId, name)
    return true
  } catch (error) {
    console.warn('[orca-chat-rename] rename failed', error)
    toast.error(translate('components.tab.bar.chatRename.failed', "Couldn't rename this chat"))
    return false
  }
}

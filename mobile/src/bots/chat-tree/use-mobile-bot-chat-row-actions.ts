// A Chats row's Rename and Delete chat, as the desktop's row menu: Rename opens a name sheet, then the host that owns the chat saves it.
import { AGENT_SESSION_PHONE_RENAME_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { BotChatTreeChat } from '../../../../src/shared/bots/chat-tree/bot-chat-tree'
import {
  botChatOffersRename,
  botChatRenameCommit,
  botChatRenameSessionId
} from '../../../../src/shared/bots/chats/bot-chat-rename'
import type { PresentAutomationSheet } from '../../automations/AutomationSheets'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { callAgentSession } from '../../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import type { BotChatTreeActions } from './MobileBotChatTree'
import { useMobileBotChatDelete } from './MobileBotChatDelete'

type ChatRowPanel = {
  client: RpcClient | null
  hostName: string
  online: boolean
  /** Re-reads the bot's chats once one is renamed or gone. */
  routeBot: { refresh: () => void }
}

/** The row menu's Rename and Delete chat, each left out where the host can't take it from a phone. */
export function useMobileBotChatRowActions(
  panel: ChatRowPanel,
  present: PresentAutomationSheet,
  showToast: (message: string) => void
): Pick<BotChatTreeActions, 'renameChat' | 'deleteChat'> {
  const renameChat = useMobileBotChatRename(panel, present, showToast)
  const deleteChat = useMobileBotChatDelete(panel, present, showToast)
  return { ...(renameChat ? { renameChat } : {}), ...(deleteChat ? { deleteChat } : {}) }
}

/** Opens the name sheet for a chat; null where the host can't take a phone's rename. */
function useMobileBotChatRename(
  panel: ChatRowPanel,
  present: PresentAutomationSheet,
  showToast: (message: string) => void
): ((chat: BotChatTreeChat) => void) | null {
  const t = useMobileTranslation()
  const offered = useRouteCapability(AGENT_SESSION_PHONE_RENAME_RUNTIME_CAPABILITY)
  const { client } = panel
  if (!client || !panel.online || !offered) {
    return null
  }
  const save = async (chat: BotChatTreeChat, name: string) => {
    try {
      await callAgentSession(
        client,
        'agentSession.rename',
        { sessionId: botChatRenameSessionId(chat), name },
        undefined,
        { failWhenDisconnected: true }
      )
      panel.routeBot.refresh()
    } catch {
      showToast(t('chats.rename.failed', "Couldn't rename the chat"))
    }
  }
  return (chat) => {
    if (!botChatOffersRename(chat)) {
      return
    }
    present({
      kind: 'text',
      title: t('session.sheets.renameChat', 'Rename chat'),
      value: chat.title,
      placeholder: t('session.sheets.chatName', 'Chat name'),
      onSubmit: (value) => {
        const name = botChatRenameCommit(chat.title, value)
        if (name) {
          void save(chat, name)
        }
      }
    })
  }
}

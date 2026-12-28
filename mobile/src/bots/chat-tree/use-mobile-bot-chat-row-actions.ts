// A Chats row's Rename and Delete chat, as the desktop's row menu: Rename opens a name sheet, then the host that owns the chat saves it.
import {
  AGENT_SESSION_PHONE_RENAME_RUNTIME_CAPABILITY,
  AGENT_SESSION_RENAME_EXPECTED_NAME_RUNTIME_CAPABILITY
} from '../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { BotChatTreeChat } from '../../../../src/shared/bots/chat-tree/bot-chat-tree'
import {
  botChatOffersRename,
  botChatRenameCommit,
  botChatRenameSessionId
} from '../../../../src/shared/bots/chats/bot-chat-rename'
import type { PresentAutomationSheet } from '../../automations/AutomationSheets'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { callAgentSession } from '../../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import { captureChatRenameBaseline } from '../../session/tabs/mobile-session-rename-mutations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  useOptionalRouteCapability,
  useRouteCapability
} from '../../worktree/execution-hosts/use-route-capability'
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

type RenameBaseline = ReturnType<typeof captureChatRenameBaseline>

/** Opens the name sheet for a chat; null where the host can't take a phone's rename. */
function useMobileBotChatRename(
  panel: ChatRowPanel,
  present: PresentAutomationSheet,
  showToast: (message: string) => void
): ((chat: BotChatTreeChat) => void) | null {
  const t = useMobileTranslation()
  const offered = useRouteCapability(AGENT_SESSION_PHONE_RENAME_RUNTIME_CAPABILITY)
  const conditional = useOptionalRouteCapability(
    AGENT_SESSION_RENAME_EXPECTED_NAME_RUNTIME_CAPABILITY
  )
  const { client } = panel
  if (!client || !panel.online || !offered) {
    return null
  }
  const save = async (sessionId: string, name: string, baseline: RenameBaseline) => {
    try {
      const result = await callAgentSession<{ applied?: boolean }>(
        client,
        'agentSession.rename',
        { sessionId, name, ...baseline },
        undefined,
        { failWhenDisconnected: true }
      )
      if (result.applied === false) {
        showToast(t('chats.rename.changedElsewhere', 'The chat was renamed elsewhere.'))
      }
    } catch {
      // The host may have saved it before the reply was lost: the re-read shows which, nothing is resent.
      showToast(
        t('chats.rename.unconfirmed', "Couldn't confirm the rename. Check the chat's name.")
      )
    } finally {
      panel.routeBot.refresh()
    }
  }
  return (chat) => {
    if (!botChatOffersRename(chat)) {
      return
    }
    const sessionId = botChatRenameSessionId(chat)
    // Taken when the sheet opens, so a rename made elsewhere meanwhile is refused, not overwritten.
    const baseline = conditional ? captureChatRenameBaseline(client, sessionId) : {}
    present({
      kind: 'text',
      title: t('session.sheets.renameChat', 'Rename chat'),
      value: chat.title,
      placeholder: t('session.sheets.chatName', 'Chat name'),
      onSubmit: (value) => {
        const name = botChatRenameCommit(chat.title, value)
        if (name) {
          void save(sessionId, name, baseline)
        }
      }
    })
  }
}

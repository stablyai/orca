// Delete chat on a Chats row, as the desktop's row menu (BotChatRowMenu): a long-press opens Open, Pin
// and Delete chat, a confirm beside the drawer asks, then the chat's host deletes it and closes its tabs.
import { useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { View, type HostInstance } from 'react-native'
import { ArrowUpRight, Pin, PinOff, Trash2 } from 'lucide-react-native'
import {
  AGENT_SESSION_PHONE_DELETE_RUNTIME_CAPABILITY,
  orcaChatDeleteRefusalText,
  type OrcaChatDeleteResult
} from '../../../../src/shared/agent-session/chat-deletion/orca-chat-delete'
import {
  botChatOffersDelete,
  type BotChatTreeChat
} from '../../../../src/shared/bots/chat-tree/bot-chat-tree'
import type { PresentAutomationSheet } from '../../automations/AutomationSheets'
import type { ListRow } from '../../components/list/ListGroup'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { callAgentSession } from '../../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BotChatTreeActions } from './MobileBotChatTree'
import { useMobileBotChatPin } from './use-mobile-bot-chat-pin'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'

// The desktop's wait: the host stops a running chat before it deletes it.
const DELETE_TIMEOUT_MS = 120_000

type RowActions = Pick<BotChatTreeActions, 'pinChat' | 'deleteChat'>

/** The row's long-press, and Pin named for a screen reader. */
type ChatRowActions = Pick<
  ComponentProps<typeof ListRow>,
  'onLongPress' | 'accessibilityActions' | 'onAccessibilityAction'
>

/** Pin, and a delete that asks first, on the chat's host; no delete where it can't take a phone's. */
export function useMobileBotChatRowActions(
  panel: {
    client: RpcClient | null
    hostName: string
    online: boolean
    /** Re-reads the bot's chats once one is gone or pinned. */
    routeBot: { bot: { id: string }; refresh: () => void }
  },
  present: PresentAutomationSheet,
  showToast: (message: string) => void
): RowActions {
  const t = useMobileTranslation()
  const offered = useRouteCapability(AGENT_SESSION_PHONE_DELETE_RUNTIME_CAPABILITY)
  const { client, routeBot } = panel
  const reached = panel.online ? client : null
  const pinChat = useMobileBotChatPin(reached, routeBot.bot.id, routeBot.refresh, showToast)
  if (!client || !panel.online || !offered) {
    return { pinChat }
  }
  const remove = async (chat: BotChatTreeChat) => {
    try {
      const result = await callAgentSession<OrcaChatDeleteResult>(
        client,
        'agentSession.delete',
        { sessionId: chat.chatId },
        DELETE_TIMEOUT_MS,
        // A confirm the connection dropped under says so now, never deletes on a later reconnect.
        { failWhenDisconnected: true }
      )
      // Not found: another delete got there first, so the chat is gone all the same.
      if (result.outcome === 'deleted' || result.reason === 'not-found') {
        panel.routeBot.refresh()
        return
      }
      showToast(orcaChatDeleteRefusalText(t, result.reason))
    } catch {
      showToast(t('chats.delete.failed', "Couldn't delete the chat"))
    }
  }
  const deleteChat = (chat: BotChatTreeChat) =>
    present({
      kind: 'confirm',
      title: t('chats.delete.title', 'Delete this chat?'),
      message: t(
        'chats.delete.descriptionHost',
        "It's deleted permanently from {{host}}. This can't be undone.",
        { host: panel.hostName }
      ),
      confirmLabel: t('chats.delete.action', 'Delete'),
      destructive: true,
      onConfirm: () => void remove(chat)
    })
  return { pinChat, deleteChat }
}

/** A chat row with the desktop's row menu on long-press, where the chat can be pinned or deleted. */
export function MobileBotChatMenu({
  chat,
  onOpen,
  actions: { pinChat, deleteChat },
  children
}: {
  chat: BotChatTreeChat
  onOpen: () => void
  actions: RowActions
  children: (row: ChatRowActions) => ReactNode
}) {
  const t = useMobileTranslation()
  const anchor = useRef<HostInstance>(null)
  const [open, setOpen] = useState(false)
  const pin =
    pinChat && chat.pinned !== undefined
      ? {
          label: chat.pinned ? t('bots.chats.unpin', 'Unpin') : t('bots.chats.pin', 'Pin'),
          icon: chat.pinned ? PinOff : Pin,
          closeBeforePress: true,
          onPress: () => pinChat(chat)
        }
      : null
  const remove = deleteChat && botChatOffersDelete(chat) ? () => deleteChat(chat) : null
  if (!pin && !remove) {
    return children({})
  }
  return (
    <View ref={anchor} collapsable={false}>
      {/* ListRow buzzes on long-press. */}
      {children({
        onLongPress: () => setOpen(true),
        ...(pin && {
          accessibilityActions: [{ name: 'pin', label: pin.label }],
          onAccessibilityAction: ({ nativeEvent }) => {
            if (nativeEvent.actionName === 'pin') {
              pin.onPress()
            }
          }
        })
      })}
      <PullDownMenu
        visible={open}
        anchorRef={anchor}
        groups={[
          [
            {
              label: t('bots.chats.open', 'Open'),
              icon: ArrowUpRight,
              closeBeforePress: true,
              onPress: onOpen
            },
            ...(pin ? [pin] : [])
          ],
          remove
            ? [
                {
                  label: t('bots.chats.delete', 'Delete chat'),
                  icon: Trash2,
                  destructive: true,
                  closeBeforePress: true,
                  onPress: remove
                }
              ]
            : []
        ]}
        onClose={() => setOpen(false)}
      />
    </View>
  )
}

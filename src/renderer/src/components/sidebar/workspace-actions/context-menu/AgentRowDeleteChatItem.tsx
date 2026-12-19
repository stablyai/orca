// Delete chat on a workspace's chat row, as a bot chat row offers it: the chat's host deletes it,
// with its tabs, after the same confirm. Off with the reason for a group room's member chat or a host
// too old to delete chats.
import type React from 'react'
import { Trash2 } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { MenuItemBlockedReason } from '@/components/ui/menu-item-blocked-reason'
import { useTranslate } from '@/i18n/use-translate'
import {
  orcaChatGroupDeleteReason,
  useDeleteOrcaChat,
  useOrcaChatDeleteHostReason
} from '@/lib/agent-session/chat-deletion/orca-chat-delete'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'

export function AgentRowDeleteChatItem({
  chat
}: {
  chat: { hostId: ExecutionHostId; sessionId: string }
}): React.JSX.Element {
  const t = useTranslate()
  const deleteChat = useDeleteOrcaChat()
  const hostReason = useOrcaChatDeleteHostReason(chat.hostId)
  const reason = isBotGroupMemberSession(chat.sessionId) ? orcaChatGroupDeleteReason(t) : hostReason
  const label = t('components.sidebar.agentRowMenu.deleteChat', 'Delete chat')
  return (
    <>
      <DropdownMenuSeparator />
      <MenuItemBlockedReason
        reason={reason}
        label={label}
        side="right"
        render={(blocked) => (
          <DropdownMenuItem
            variant="destructive"
            {...blocked}
            onSelect={reason ? undefined : () => void deleteChat(chat)}
          >
            <Trash2 className="size-3.5" />
            {label}
          </DropdownMenuItem>
        )}
      />
    </>
  )
}

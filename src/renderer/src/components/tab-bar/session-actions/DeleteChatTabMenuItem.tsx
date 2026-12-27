import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { MenuItemBlockedReason } from '@/components/ui/menu-item-blocked-reason'
import { useTranslate } from '@/i18n/use-translate'
import {
  orcaChatGroupDeleteReason,
  useDeleteOrcaChat,
  useOrcaChatDeleteHostReason
} from '@/lib/agent-session/chat-deletion/orca-chat-delete'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { readChatTabOwner, type ChatTabRef } from './chat-tab-owner'

/** Nothing when no host is recorded as owning the chat: a guess could delete on the wrong one. */
export function DeleteChatTabMenuItem(props: ChatTabRef): React.JSX.Element | null {
  const [hostId] = useState(() => readChatTabOwner(props))
  return hostId ? <DeleteChatItem hostId={hostId} sessionId={props.sessionId} /> : null
}

function DeleteChatItem({
  hostId,
  sessionId
}: {
  hostId: ExecutionHostId
  sessionId: string
}): React.JSX.Element {
  const t = useTranslate()
  const deleteChat = useDeleteOrcaChat()
  const hostReason = useOrcaChatDeleteHostReason(hostId)
  const reason = isBotGroupMemberSession(sessionId) ? orcaChatGroupDeleteReason(t) : hostReason
  const label = t('bots.chats.delete', 'Delete chat')
  return (
    <>
      <ContextMenuSeparator />
      <MenuItemBlockedReason
        reason={reason}
        label={label}
        side="right"
        render={(blocked) => (
          <ContextMenuItem
            variant="destructive"
            {...blocked}
            onSelect={reason ? undefined : () => void deleteChat({ hostId, sessionId })}
          >
            <Trash2 className="size-3.5" />
            {label}
          </ContextMenuItem>
        )}
      />
    </>
  )
}

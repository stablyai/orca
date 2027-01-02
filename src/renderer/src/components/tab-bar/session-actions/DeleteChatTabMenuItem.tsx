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
import { useStructuredAgentSessionLaunchLifecycle } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import { legacyStructuredChatRenameOwner } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store/index'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

type ChatTabRef = { worktreeId: string; unifiedTabId: string; sessionId: string }

/** Nothing when no host is recorded as owning the chat: a guess could delete on the wrong one. */
export function DeleteChatTabMenuItem(props: ChatTabRef): React.JSX.Element | null {
  const [hostId] = useState(() => {
    const state = useAppStore.getState()
    const tab = state.unifiedTabsByWorktree[props.worktreeId]?.find(
      (candidate) => candidate.id === props.unifiedTabId
    )
    return tab ? legacyStructuredChatRenameOwner(state, tab) : null
  })
  const launch = useStructuredAgentSessionLaunchLifecycle(props.worktreeId, props.sessionId)
  // Until its launch is published, the host may have no chat to delete.
  const created = launch === null || launch === 'published'
  return hostId && created ? <DeleteChatItem hostId={hostId} sessionId={props.sessionId} /> : null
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

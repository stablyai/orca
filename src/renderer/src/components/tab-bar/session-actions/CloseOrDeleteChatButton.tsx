import type { ComponentProps } from 'react'
import { useDeleteOrcaChat } from '@/lib/agent-session/chat-deletion/orca-chat-delete'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { SortableTabCloseButton } from '../terminal-tabs/SortableTabCloseButton'
import { readChatTabOwner, type ChatTabRef } from './chat-tab-owner'

/** A chat tab's close button that asks whether to close or delete; one that can't be deleted closes. */
export function CloseOrDeleteChatButton({
  chat,
  onClose,
  ...button
}: ComponentProps<typeof SortableTabCloseButton> & { chat: ChatTabRef }): React.JSX.Element {
  const deleteChat = useDeleteOrcaChat()
  const closeOrDelete = (): void => {
    const hostId = readChatTabOwner(chat)
    if (!hostId || isBotGroupMemberSession(chat.sessionId)) {
      onClose()
      return
    }
    void deleteChat({ hostId, sessionId: chat.sessionId }, onClose)
  }
  return <SortableTabCloseButton {...button} onClose={closeOrDelete} />
}

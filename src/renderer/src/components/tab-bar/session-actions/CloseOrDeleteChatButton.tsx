import { useRef, type ComponentProps } from 'react'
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
  // A paired host is checked before the dialog opens; a second click meanwhile would queue another.
  const asking = useRef(false)
  const closeOrDelete = (): void => {
    if (asking.current) {
      return
    }
    const hostId = readChatTabOwner(chat)
    if (!hostId || isBotGroupMemberSession(chat.sessionId)) {
      onClose()
      return
    }
    asking.current = true
    void deleteChat({ hostId, sessionId: chat.sessionId }, onClose).finally(() => {
      asking.current = false
    })
  }
  return <SortableTabCloseButton {...button} onClose={closeOrDelete} />
}

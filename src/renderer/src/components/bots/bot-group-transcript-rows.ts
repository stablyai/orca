import { useEffect, type RefObject } from 'react'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { NATIVE_CHAT_MESSAGES_CHANGED_EVENT } from '../native-chat/composer/reply/native-chat-reply-context'
import { nativeChatRowCopyText } from '../native-chat/messages/actions/native-chat-message-copy-text'

/** The rows a room draws, by owner (each turn, and the room's own posts), so the shared chat menu
 *  copies any of them as a chat tab copies its rows. */
export class BotGroupTranscriptRows {
  private readonly byOwner = new Map<string, readonly NativeChatMessage[]>()
  private changePending = false

  // A page of turns mounts together. Ask the reply strip to check the final rows just once.
  private announceChange(rootRef: RefObject<HTMLElement | null>): void {
    if (this.changePending) {
      return
    }
    this.changePending = true
    queueMicrotask(() => {
      this.changePending = false
      rootRef.current?.dispatchEvent(new Event(NATIVE_CHAT_MESSAGES_CHANGED_EVENT))
    })
  }

  set(
    owner: string,
    messages: readonly NativeChatMessage[],
    rootRef: RefObject<HTMLElement | null>
  ): () => void {
    this.byOwner.set(owner, messages)
    this.announceChange(rootRef)
    return () => {
      if (this.byOwner.get(owner) === messages) {
        this.byOwner.delete(owner)
        this.announceChange(rootRef)
      }
    }
  }

  messageCopyText = (messageId: string): string | null => {
    for (const messages of this.byOwner.values()) {
      const message = messages.find((entry) => entry.id === messageId)
      if (message) {
        return nativeChatRowCopyText(message)
      }
    }
    return null
  }
}

export function useBotGroupTranscriptRows(
  rows: BotGroupTranscriptRows,
  owner: string,
  messages: readonly NativeChatMessage[],
  rootRef: RefObject<HTMLElement | null>
): void {
  useEffect(() => rows.set(owner, messages, rootRef), [rows, owner, messages, rootRef])
}

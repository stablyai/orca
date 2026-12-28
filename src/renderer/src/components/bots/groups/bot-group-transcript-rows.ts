import { useEffect } from 'react'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { nativeChatRowCopyText } from '../../native-chat/messages/actions/native-chat-message-copy-text'
import type { NativeChatReplyBot } from '../../native-chat/composer/reply/native-chat-reply-context'

type OwnerRows = { messages: readonly NativeChatMessage[]; bot: NativeChatReplyBot | null }

const sameMessages = (a: readonly NativeChatMessage[], b: readonly NativeChatMessage[]) =>
  a.length === b.length && a.every((message, index) => message.id === b[index]?.id)

/** The rows a room draws, by owner (each turn, and the room's own posts), so the shared chat menu
 *  copies any of them as a chat tab copies its rows. */
export class BotGroupTranscriptRows {
  private readonly byOwner = new Map<string, OwnerRows>()
  private readonly listeners = new Set<() => void>()

  /** Called when a message is drawn or goes away, not as one's words grow. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  add(owner: string): () => void {
    this.byOwner.set(owner, { messages: [], bot: null })
    return () => {
      this.byOwner.delete(owner)
      this.changed()
    }
  }

  update(owner: string, messages: readonly NativeChatMessage[], bot: NativeChatReplyBot | null) {
    const previous = this.byOwner.get(owner)
    if (!previous) {
      return
    }
    this.byOwner.set(owner, { messages, bot })
    if (!sameMessages(previous.messages, messages)) {
      this.changed()
    }
  }

  messageCopyText = (messageId: string): string | null => {
    const message = this.find(messageId)?.message
    return message ? nativeChatRowCopyText(message) : null
  }

  messageReplyBot = (messageId: string): NativeChatReplyBot | null =>
    this.find(messageId)?.bot ?? null

  private find(messageId: string) {
    for (const { messages, bot } of this.byOwner.values()) {
      const message = messages.find((entry) => entry.id === messageId)
      if (message) {
        return { message, bot }
      }
    }
    return null
  }

  private changed(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }
}

export function useBotGroupTranscriptRows(
  rows: BotGroupTranscriptRows,
  owner: string,
  messages: readonly NativeChatMessage[],
  bot: NativeChatReplyBot | null = null
): void {
  useEffect(() => rows.add(owner), [rows, owner])
  useEffect(() => rows.update(owner, messages, bot), [rows, owner, messages, bot])
}

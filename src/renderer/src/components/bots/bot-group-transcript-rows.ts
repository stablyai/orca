import { useEffect } from 'react'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { nativeChatRowCopyText } from '../native-chat/messages/actions/native-chat-message-copy-text'

/** The rows a room draws, by owner (each turn, and the room's own posts), so the shared chat menu
 *  copies any of them as a chat tab copies its rows. */
export class BotGroupTranscriptRows {
  private readonly byOwner = new Map<string, readonly NativeChatMessage[]>()

  private readonly listeners = new Set<() => void>()
  private snapshot: readonly [string, readonly NativeChatMessage[]][] | null = null

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  read = (): readonly [string, readonly NativeChatMessage[]][] =>
    (this.snapshot ??= [...this.byOwner])

  private publish(): void {
    this.snapshot = null
    for (const listener of this.listeners) {
      listener()
    }
  }

  set(owner: string, messages: readonly NativeChatMessage[]): () => void {
    this.byOwner.set(owner, messages)
    this.publish()
    return () => {
      if (this.byOwner.get(owner) === messages) {
        this.byOwner.delete(owner)
        this.publish()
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
  messages: readonly NativeChatMessage[]
): void {
  useEffect(() => rows.set(owner, messages), [rows, owner, messages])
}

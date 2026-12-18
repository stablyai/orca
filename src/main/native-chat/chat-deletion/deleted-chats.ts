// The host's deleted chats, in memory: loaded from their tombstones as the chat store opens, added
// to by each delete's commit. Their ids are never reused, their conversations never listed or adopted.

import type { ProviderHistoryChange } from '../../../shared/agent-session/chat-deletion/orca-chat-delete'

/** A provider conversation as Session History rows it: the chat's agent and the row's session id. */
export type DeletedChatConversation = { provider: string; providerSessionId: string }

export type DeletedChat = {
  /** The first session of the chat's /clear lineage. */
  chatId: string
  sessionIds: string[]
  conversations: DeletedChatConversation[]
  providerAction?: ProviderHistoryChange
}

const conversationKey = (conversation: DeletedChatConversation): string =>
  `${conversation.provider}\0${conversation.providerSessionId}`

/** The host's deleted chats, in memory: loaded with the store, added to by each delete's commit. */
export class DeletedChats {
  private readonly sessions = new Set<string>()
  private readonly providerHistory = new Map<string, DeletedChat>()
  private readonly conversations = new Set<string>()

  constructor(chats: readonly DeletedChat[] = []) {
    chats.forEach(this.add)
  }

  add = (chat: DeletedChat): void => {
    for (const id of chat.sessionIds) {
      this.sessions.add(id)
      if (chat.providerAction) {
        this.providerHistory.set(id, chat)
      }
    }
    chat.conversations.forEach((conversation) =>
      this.conversations.add(conversationKey(conversation))
    )
  }

  providerHistoryForSession = (sessionId: string): DeletedChat | undefined =>
    this.providerHistory.get(sessionId)

  hasSession = (sessionId: string): boolean => this.sessions.has(sessionId)

  hasConversation = (conversation: DeletedChatConversation): boolean =>
    this.conversations.has(conversationKey(conversation))
}

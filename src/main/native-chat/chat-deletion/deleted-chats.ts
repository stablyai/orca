// The host's deleted chats, in memory: loaded from their tombstones as the chat store opens, added
// to by each delete's commit. Their ids are never reused, their conversations never listed or adopted.

/** A provider conversation as Session History rows it: the chat's agent and the row's session id. */
export type DeletedChatConversation = { provider: string; providerSessionId: string }

export type DeletedChat = {
  /** The first session of the chat's /clear lineage. */
  chatId: string
  sessionIds: string[]
  /** Older tombstones lack host evidence. A session can switch providers without changing hosts. */
  localSessionIds?: string[]
  conversations: DeletedChatConversation[]
}

const conversationKey = (conversation: DeletedChatConversation): string =>
  `${conversation.provider}\0${conversation.providerSessionId}`

/** The host's deleted chats, in memory: loaded with the store, added to by each delete's commit. */
export class DeletedChats {
  private readonly sessions = new Map<string, boolean>()
  private readonly conversations = new Set<string>()

  constructor(chats: readonly DeletedChat[] = []) {
    chats.forEach(this.add)
  }

  add = (chat: DeletedChat): void => {
    const local = new Set(chat.localSessionIds)
    for (const id of chat.sessionIds) {
      this.sessions.set(id, local.has(id))
    }
    chat.conversations.forEach((conversation) =>
      this.conversations.add(conversationKey(conversation))
    )
  }

  hasSession = (sessionId: string): boolean => this.sessions.has(sessionId)

  hasLocalSession = (sessionId: string): boolean => this.sessions.get(sessionId) === true

  hasConversation = (conversation: DeletedChatConversation): boolean =>
    this.conversations.has(conversationKey(conversation))
}

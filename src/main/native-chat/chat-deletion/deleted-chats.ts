// The host's deleted chats, in memory: loaded from their tombstones as the chat store opens, added
// to by each delete's commit. Their ids are never reused, their conversations never listed or adopted.

/** A provider conversation as Session History rows it: the chat's agent and the row's session id. */
export type DeletedChatConversation = { provider: string; providerSessionId: string }

export type DeletedChat = {
  /** The first session of the chat's /clear lineage. */
  chatId: string
  sessionIds: string[]
  conversations: DeletedChatConversation[]
  /** A deleted bot's chat whose copies in the agents' own folders still have to go. */
  copiesOwed?: { botId: string; bot: string; tries: number }
}

type OwingChat = DeletedChat & Required<Pick<DeletedChat, 'copiesOwed'>>

const conversationKey = (conversation: DeletedChatConversation): string =>
  `${conversation.provider}\0${conversation.providerSessionId}`

/** The host's deleted chats, in memory: loaded with the store, added to by each delete's commit. */
export class DeletedChats {
  private readonly sessions = new Set<string>()
  private readonly conversations = new Set<string>()
  private readonly owing = new Map<string, OwingChat>()

  constructor(chats: readonly DeletedChat[] = []) {
    chats.forEach(this.add)
  }

  add = (chat: DeletedChat): void => {
    const { chatId, copiesOwed } = chat
    void (copiesOwed ? this.owing.set(chatId, { ...chat, copiesOwed }) : this.owing.delete(chatId))
    chat.sessionIds.forEach((id) => this.sessions.add(id))
    chat.conversations.forEach((conversation) =>
      this.conversations.add(conversationKey(conversation))
    )
  }

  owingCopies = (): OwingChat[] => [...this.owing.values()]

  sessionIds = (): string[] => [...this.sessions]

  hasSession = (sessionId: string): boolean => this.sessions.has(sessionId)

  hasConversation = (conversation: DeletedChatConversation): boolean =>
    this.conversations.has(conversationKey(conversation))
}

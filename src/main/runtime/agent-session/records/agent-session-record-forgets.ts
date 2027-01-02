// The record store's deletions: a chat at rest the deleted-workspace sweep forgets, and the user's
// Delete chat, which forgets a whole /clear lineage and keeps its tombstone for good.
import type { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'
import { DeletedChats, type DeletedChat } from '../../../native-chat/chat-deletion/deleted-chats'
import type { AgentSessionChatForget, AgentSessionIdleForget } from './agent-session-record-forget'
import type { AgentSessionStoreTransactions } from './agent-session-store-transactions'
import type { AgentSessionRecordTabs } from './agent-session-record-tabs'

/** Every deleted chat's tombstone, read once as the store opens. */
export async function readDeletedChats(
  journalDatabase: JournalSqlDatabase
): Promise<DeletedChat[]> {
  const result = await journalDatabase.readers.database({ kind: 'deleted-chats' })
  if (result.kind !== 'deleted-chats') {
    throw new Error('journal reader returned no deleted chats')
  }
  return result.chats
}

/** `conversations` runs in the store's queue, once every earlier commit is published: chats deleted
 *  together each see the other already gone, and an adoption that landed first is kept. */
export type AgentSessionChatDeletion = Omit<AgentSessionChatForget, 'conversations'> & {
  conversations: () => AgentSessionChatForget['conversations']
}

export class AgentSessionRecordForgets {
  /** Deleted chats: their ids are never reused, their conversations never listed or adopted. */
  readonly deletedChats: DeletedChats

  constructor(
    private readonly transactions: Pick<
      AgentSessionStoreTransactions,
      'command' | 'commandIfNeeded' | 'legacySessionTabIds'
    >,
    private readonly journalDatabase: Pick<
      JournalSqlDatabase,
      'conversions' | 'forgetChat' | 'readers'
    >,
    deletedChats: readonly DeletedChat[],
    private readonly tabs: Pick<AgentSessionRecordTabs, 'holdsNoTab'>
  ) {
    this.deletedChats = new DeletedChats(deletedChats)
  }

  refuseDeletedSession(sessionId: string): void {
    if (this.deletedChats.hasSession(sessionId)) {
      throw new Error('agent_session_deleted')
    }
  }

  /** Told when a chat an older Orca saved has been copied in, so a skipped deletion can retry. */
  onChatCopied = (listener: (sessionId: string) => void): (() => void) =>
    this.journalDatabase.conversions.onCopied(listener)

  /** Deletes a chat at rest for good, with its tab, when `stillWanted` agrees after any conversion
   *  of it. Its journal rows follow in background pages on the next maintenance tick, so a batch
   *  of deletions shares one pass. The caller holds the chat's conversation lane, so nothing opens
   *  it meanwhile. */
  forgetIdleChat = async (
    forget: AgentSessionIdleForget,
    stillWanted: () => Promise<boolean>,
    commitStarting?: () => void
  ): Promise<boolean | 'uncopied'> => {
    // Cleanup never copies a chat an older Orca saved: it waits until idle conversion has copied it,
    // so nothing here waits for idle, holds a lane meanwhile, or writes during a low-disk backoff.
    // A chat never opened in this store has nothing to copy and is deleted as before.
    const copy = await this.journalDatabase.readers.database({
      kind: 'chat-copy-state',
      sessionId: forget.sessionId
    })
    if (copy.kind !== 'chat-copy-state' || copy.state === 'pending') {
      return 'uncopied'
    }
    return this.journalDatabase.forgetChat(forget.sessionId, async () => {
      if (!(await stillWanted())) {
        return false
      }
      commitStarting?.()
      return this.transactions.command({
        kind: 'forget-idle',
        ...forget,
        legacyTabIds: this.transactions.legacySessionTabIds,
        tabless: this.tabs.holdsNoTab(forget.sessionId)
      })
    })
  }

  /** Deletes every session of a chat for good with their tabs and its tombstone, in one commit, or
   *  none: each must be at rest. The caller holds every session's conversation lane; each journal
   *  lane is held here after any conversion. */
  forgetChat = (forget: AgentSessionChatDeletion): Promise<boolean> => {
    const inJournalLanes = (ids: readonly string[]): Promise<boolean> => {
      const [first, ...rest] = ids
      return first === undefined
        ? this.commitChatForget(forget)
        : this.journalDatabase.forgetChat(first, () => inJournalLanes(rest))
    }
    return inJournalLanes(forget.sessionIds)
  }

  /** Saves how often the copies these chats still owe were tried; without `tries` they owe none. */
  noteCopies = (owing: readonly DeletedChat[], tries?: number) =>
    this.transactions.command({
      kind: 'deleted-chats',
      chats: owing.map(({ copiesOwed, ...chat }) =>
        copiesOwed && tries ? { ...chat, copiesOwed: { ...copiesOwed, tries } } : chat
      )
    })

  private async commitChatForget({
    conversations,
    ...forget
  }: AgentSessionChatDeletion): Promise<boolean> {
    let deleted: AgentSessionChatForget = { ...forget, conversations: [] }
    const forgotten = await this.transactions.commandIfNeeded(() => {
      deleted = { ...forget, conversations: conversations() }
      return {
        kind: 'forget-chat',
        ...deleted,
        legacyTabIds: this.transactions.legacySessionTabIds
      }
    })
    if (forgotten) {
      this.deletedChats.add(deleted)
    }
    return forgotten === true
  }
}

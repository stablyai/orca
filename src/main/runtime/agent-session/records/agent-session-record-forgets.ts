// The record store's deletions: a chat at rest the deleted-workspace sweep forgets, and the user's
// Delete chat, which forgets a whole /clear lineage and keeps its tombstone for good.
import { setImmediate } from 'node:timers/promises'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'
import type {
  AutomationQueuedCard,
  AutomationQueuedPrompts
} from '../../../native-chat/agent-session-journal/journal-message-chats'
import {
  DeletedChats,
  deletedChatConversationKey,
  type DeletedChat
} from '../../../native-chat/chat-deletion/deleted-chats'
import { chatRecordConversationKeys } from '../../../native-chat/chat-deletion/chat-record-conversations'
import type { AgentSessionChatForget, AgentSessionIdleForget } from './agent-session-record-forget'
import {
  collectWorkspaceRekeySessionIds,
  hasLocalFolderWorkspaceRecords,
  type AgentSessionWorkspaceRekey
} from './agent-session-workspace-rekey'
import type { AgentSessionStoreTransactions } from './agent-session-store-transactions'
import { AgentSessionRecordTabs } from './agent-session-tab-table'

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

export abstract class AgentSessionRecordForgets extends AgentSessionRecordTabs {
  /** Deleted chats: their ids are never reused, their conversations never listed or adopted. */
  readonly deletedChats: DeletedChats
  private readonly loadedLocalFolderWorkspaceIds: Set<string>

  constructor(
    transactions: AgentSessionStoreTransactions,
    protected readonly journalDatabase: JournalSqlDatabase,
    deletedChats: readonly DeletedChat[],
    loadedLocalFolderWorkspaceIds?: ReadonlySet<string>
  ) {
    super(transactions)
    this.deletedChats = new DeletedChats(deletedChats)
    this.loadedLocalFolderWorkspaceIds = new Set(loadedLocalFolderWorkspaceIds)
  }

  async hideSessionTabs(admit: () => string[]): Promise<void> {
    await this.transactions.commandIfNeeded(() => {
      const sessionIds = admit()
      return sessionIds.length
        ? { kind: 'tabs-hide', sessionIds, legacyTabIds: this.transactions.legacySessionTabIds }
        : null
    })
  }

  hasLoadedLocalFolderWorkspaces = (): boolean => this.loadedLocalFolderWorkspaceIds.size > 0

  hasLoadedLocalFolderWorkspace = (workspaceId: string): boolean =>
    this.loadedLocalFolderWorkspaceIds.has(workspaceId)

  /** The chats that hold a message by this id: a send Orca lost track of, found again by its id. */
  chatsHoldingMessage = async (messageId: string): Promise<string[]> => {
    const read = await this.journalDatabase.readers.database({ kind: 'message-chats', messageId })
    if (read.kind !== 'message-chats') {
      throw new Error('journal reader returned no chats')
    }
    return read.sessionIds
  }

  /** The automation's prompts still queued, found without opening a chat. */
  cardsQueuedByAutomation = async (
    prompts: AutomationQueuedPrompts
  ): Promise<AutomationQueuedCard[]> => {
    const read = await this.journalDatabase.readers.database({
      kind: 'automation-queue-cards',
      ...prompts
    })
    if (read.kind !== 'automation-queue-cards') {
      throw new Error('journal reader returned no cards')
    }
    return read.cards
  }

  chatBytes = async (
    sessionIds: readonly string[],
    signal: AbortSignal
  ): Promise<Map<string, number>> => {
    const bytes = new Map<string, number>()
    for (let start = 0; start < sessionIds.length; start += 32) {
      const read = await this.journalDatabase.readers.database(
        { kind: 'chat-bytes', sessionIds: sessionIds.slice(start, start + 32) },
        { signal }
      )
      if (read.kind !== 'chat-bytes') {
        throw new Error('journal reader returned no chat sizes')
      }
      for (const [id, size] of read.bytes) {
        bytes.set(id, size)
      }
      await setImmediate(undefined, { signal })
    }
    return bytes
  }

  protected refuseDeletedSession(sessionId: string): void {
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
      return this.commitStoreCommand({
        kind: 'forget-idle',
        ...forget,
        legacyTabIds: this.transactions.legacySessionTabIds,
        tabless: this.holdsNoTab(forget.sessionId)
      })
    })
  }

  /** A cleanup deletes thousands of tabless chats: none should load the whole tab index. */
  private holdsNoTab(sessionId: string): boolean {
    const tabs = this.transactions.state.sessionTabs
    return (
      tabs !== null && tabs.tabIdFor(sessionId) === undefined && !tabs.isInBackground(sessionId)
    )
  }

  rekeyWorkspaceLocations = async (
    rekeys: readonly AgentSessionWorkspaceRekey[]
  ): Promise<string[]> => {
    if (rekeys.length === 0) {
      return []
    }
    const applied = await this.transactions.commandIfNeeded(() => {
      const sessionIds = collectWorkspaceRekeySessionIds(
        this.transactions.state,
        this.transactions.keyIndexes,
        rekeys
      )
      return sessionIds.length > 0
        ? { kind: 'rekey-workspace-locations' as const, sessionIds, rekeys }
        : null
    })
    if (!applied || applied.length === 0) {
      return []
    }
    const localFromIds = new Set(
      rekeys
        .filter(
          (entry) => !entry.executionHostId || entry.executionHostId === LOCAL_EXECUTION_HOST_ID
        )
        .map((entry) => entry.fromWorkspaceId)
    )
    for (const entry of applied) {
      if (
        localFromIds.has(entry.fromWorkspaceId) &&
        this.loadedLocalFolderWorkspaceIds.has(entry.fromWorkspaceId) &&
        !hasLocalFolderWorkspaceRecords(
          this.transactions.state,
          this.transactions.keyIndexes,
          entry.fromWorkspaceId
        )
      ) {
        this.loadedLocalFolderWorkspaceIds.delete(entry.fromWorkspaceId)
      }
    }
    return applied.map((entry) => entry.sessionId)
  }

  /** Deletes every session of a chat for good with their tabs and its tombstone, in one commit, or
   *  none: each must be at rest. The caller holds every session's conversation lane; each journal
   *  lane is held here after any conversion. */
  forgetChat = (forget: AgentSessionChatForget): Promise<boolean> => {
    const inJournalLanes = (ids: readonly string[]): Promise<boolean> => {
      const [first, ...rest] = ids
      return first === undefined
        ? this.commitChatForget(forget)
        : this.journalDatabase.forgetChat(first, () => inJournalLanes(rest))
    }
    return inJournalLanes(forget.sessionIds)
  }

  private async commitChatForget(forget: AgentSessionChatForget): Promise<boolean> {
    let tombstone = forget
    const forgotten = await this.transactions.commandIfNeeded(() => {
      const ids = new Set(forget.sessionIds)
      const index = this.transactions.keyIndexes.get(
        this.transactions.state,
        chatRecordConversationKeys
      )
      // A transcript still held by a surviving chat must remain available in its history.
      tombstone = {
        ...forget,
        conversations: forget.conversations.filter(
          (conversation) =>
            !index.sessionIds(deletedChatConversationKey(conversation)).some((id) => !ids.has(id))
        )
      }
      return {
        kind: 'forget-chat' as const,
        ...tombstone,
        legacyTabIds: this.transactions.legacySessionTabIds
      }
    })
    if (forgotten) {
      this.deletedChats.add(tombstone)
    }
    return forgotten ?? false
  }
}

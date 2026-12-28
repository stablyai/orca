import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  hasAgentSessionConversation,
  listAgentSessionConversations
} from './agent-session-store-state'
import type { AgentSessionStoreTransactions } from './agent-session-store-transactions'
import {
  agentSessionVisibleTabIndex,
  listVisibleAgentSessionIds,
  type AgentSessionTabVisibilityOptions
} from './agent-session-tab-table'

/** Which chats have tabs, read from the committed store and changed only through its commands. */
export class AgentSessionRecordTabs {
  private readonly legacyTabIds: ReadonlySet<string>

  constructor(
    private readonly transactions: Pick<
      AgentSessionStoreTransactions,
      'command' | 'commandIfNeeded' | 'legacySessionTabIds' | 'state'
    >
  ) {
    this.legacyTabIds = new Set(transactions.legacySessionTabIds)
  }

  listVisibleSessionIds = (): string[] =>
    this.transactions.state.sessionTabs
      ? listVisibleAgentSessionIds(this.transactions.state)
      : this.transactions.legacySessionTabIds.filter((id) => this.isSessionTabVisible(id))

  isSessionTabVisible = (id: string): boolean =>
    (this.transactions.state.sessionTabs
      ? this.transactions.state.sessionTabs.tabIdFor(id) !== undefined
      : this.legacyTabIds.has(id)) && hasAgentSessionConversation(this.transactions.state, id)

  isSessionTabRetired = (id: string): boolean =>
    this.transactions.state.sessionTabs !== null && !this.isSessionTabVisible(id)

  initializeSessionTabs(): Promise<void> {
    return this.transactions.command({
      kind: 'tabs-initialize',
      legacyTabIds: this.transactions.legacySessionTabIds
    })
  }

  getVisibleSessionTabIndex = (): { present: boolean; sessionIds: string[] } =>
    agentSessionVisibleTabIndex(this.transactions.state)

  getSessionTabId = (sessionId: string): string | null =>
    this.transactions.state.sessionTabs?.tabIdFor(sessionId) ?? null

  /** A live chat with no tab, which no person closed. */
  isSessionInBackground = (id: string): boolean =>
    (this.transactions.state.sessionTabs?.isInBackground(id) ?? false) &&
    hasAgentSessionConversation(this.transactions.state, id)

  /** Proven explicitly closed only once both the tab table and background backfill have settled. */
  isSessionExplicitlyClosed = (id: string): boolean =>
    this.transactions.state.sessionTabs?.backgroundBackfilled === true &&
    !(this.isSessionTabVisible(id) || this.isSessionInBackground(id))

  /** TEMPORARY (delete after the next release): adds once the tabless chats `select` names that
   *  predate the background list. Returns the ids added. */
  backfillBackgroundSessions(
    select: (conversation: AgentSessionConversationView) => boolean
  ): Promise<string[]> {
    const { state } = this.transactions
    if (!state.sessionTabs || state.sessionTabs.backgroundBackfilled) {
      return Promise.resolve([])
    }
    // The predicate runs here; the writer re-checks each chat is still tabless.
    const sessionIds = listAgentSessionConversations(state)
      .filter((conversation) => state.sessionTabs?.tabIdFor(conversation.sessionId) === undefined)
      .filter(select)
      .map(({ sessionId }) => sessionId)
    return this.transactions.command({ kind: 'tabs-background-backfill', sessionIds })
  }

  /** Persist chat-tab identity separately from rollback-sensitive profile tabs; explicit tabId restores hidden tabs under their old ids. */
  setSessionTabVisibility(
    sessionId: string,
    visible: boolean,
    tabId?: string,
    options: AgentSessionTabVisibilityOptions = {}
  ): Promise<void> {
    return this.transactions
      .command(
        {
          kind: 'tab-visibility',
          sessionId,
          visible,
          tabId,
          legacyTabIds: this.transactions.legacySessionTabIds,
          ...(options.writerFence ? { writerFence: options.writerFence } : {}),
          ...(options.background ? { background: true } : {}),
          ...(options.userClose ? { userClose: true } : {}),
          ...(visible || options.userClose ? { now: options.now ?? Date.now() } : {})
        },
        options.check
      )
      .then((tab) => options.capture?.(tab))
  }

  /** Publish the complete tab index in one write; a partial index would drop remaining chats on restart. */
  showSessionTabs(sessionIds: readonly string[]): Promise<void> {
    return this.transactions.command({
      kind: 'tabs-show',
      sessionIds,
      legacyTabIds: this.transactions.legacySessionTabIds
    })
  }

  /** Open chats with no tab (see `isSessionInBackground`): bot and worker chats. */
  listBackgroundSessionIds = (): string[] =>
    this.transactions.state.sessionTabs
      ?.backgroundSessionIds()
      .filter(this.isSessionInBackground) ?? []

  async hideSessionTabs(admit: () => string[]): Promise<void> {
    await this.transactions.commandIfNeeded(() => {
      const sessionIds = admit()
      return sessionIds.length
        ? { kind: 'tabs-hide', sessionIds, legacyTabIds: this.transactions.legacySessionTabIds }
        : null
    })
  }

  /** Takes chats off their workspace's list of closed and Done ones. */
  async unlistChats(sessionIds: readonly string[]): Promise<void> {
    await this.transactions.commandIfNeeded(() => {
      const marked = sessionIds.filter((id) => {
        const record = this.transactions.state.records.get(id)
        return record?.userClosedAt !== undefined || record?.userDoneAt !== undefined
      })
      return marked.length ? { kind: 'unlist-chats', sessionIds: marked } : null
    })
  }

  /** Whether the chat is Done afterwards. Taking one out of Done that isn't there changes nothing. */
  async setUserDone(sessionId: string, done: boolean, now: number): Promise<boolean> {
    const isDone = (): boolean =>
      this.transactions.state.records.get(sessionId)?.userDoneAt !== undefined
    await this.transactions.commandIfNeeded(() =>
      done || isDone()
        ? {
            kind: 'user-done',
            sessionId,
            done,
            tabless: !this.isSessionTabVisible(sessionId) && !this.isSessionInBackground(sessionId),
            now
          }
        : null
    )
    return isDone()
  }

  /** A cleanup deletes thousands of tabless chats: none should load the whole tab index. */
  holdsNoTab(sessionId: string): boolean {
    const tabs = this.transactions.state.sessionTabs
    return (
      tabs !== null && tabs.tabIdFor(sessionId) === undefined && !tabs.isInBackground(sessionId)
    )
  }
}

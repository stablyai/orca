import type { AgentSessionStoreCommand } from './agent-session-store-command'
import type { AgentSessionStoreTransactions } from './agent-session-store-transactions'
import type { AgentSessionRecordCommand } from './agent-session-record-command'
import {
  createNameIfCurrentCommand,
  type AgentSessionUserNameExpectation,
  type AgentSessionUserNameWrite,
  type CompareAndSetConversationNameOptions
} from './agent-session-record-conversation-name'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

export abstract class AgentSessionRecordPublication {
  constructor(protected readonly transactions: AgentSessionStoreTransactions) {}
  private conversationNameQueue: Promise<unknown> = Promise.resolve()
  private readonly userNameRevisions = new Map<string, number>()
  abstract holdsRecords(): boolean

  /** Notify committed death evidence from every transition; listeners must not throw. */
  onDeathEvidence(listener: (sessionId: string) => void): () => void {
    this.transactions.deathEvidenceListeners.add(listener)
    return () => this.transactions.deathEvidenceListeners.delete(listener)
  }

  /** Notify when committed records start or stop holding any chat; listeners must not throw. */
  onHeldChange(listener: () => void): () => void {
    this.transactions.heldChangeListeners.add(listener)
    return () => this.transactions.heldChangeListeners.delete(listener)
  }

  /** Each commit's written or removed record ids, and whether it changed which chats have tabs, once
   *  the commit is published. */
  onRecordsChanged = (
    listener: (sessionIds: readonly string[], tabsChanged: boolean) => void
  ): (() => void) => {
    this.transactions.recordsChanged.listeners.add(listener)
    return () => {
      this.transactions.recordsChanged.listeners.delete(listener)
    }
  }

  /** How many conversations `listConversations` lists, without listing them. */
  conversationCount = (): number =>
    this.transactions.state.records.size +
    [...this.transactions.state.unreadableRecords.values()].filter((row) => row.conversation).length

  /** The record's frozen row: a commit that writes it replaces it, so identity says it changed. */
  recordStamp = (sessionId: string): object | undefined =>
    this.transactions.state.records.get(sessionId) ??
    this.transactions.state.unreadableRecords.get(sessionId)

  protected commitRecordCommand<C extends AgentSessionRecordCommand>(
    id: string,
    command: C,
    check?: () => void
  ) {
    return this.transactions.record(id, command, check)
  }

  protected commitStoreCommand<C extends AgentSessionStoreCommand>(command: C, check?: () => void) {
    return this.transactions.command(command, check)
  }

  userNameRevision = (sessionId: string): number => this.userNameRevisions.get(sessionId) ?? 0

  protected commitUserConversationName(
    sessionId: string,
    name: string,
    write: AgentSessionUserNameWrite,
    expectation?: AgentSessionUserNameExpectation
  ): Promise<{ record: AgentSessionRecord; applied: boolean; changed: boolean }> {
    const run = this.conversationNameQueue.then(async () => {
      const result = await this.commitRecordCommand(sessionId, {
        kind: 'user-name',
        name,
        write,
        now: Date.now(),
        expectation
      })
      if (result.applied) {
        this.userNameRevisions.set(sessionId, this.userNameRevision(sessionId) + 1)
      }
      return result
    })
    this.conversationNameQueue = run.catch(() => {})
    return run
  }

  protected commitCompareAndSetConversationName(
    sessionId: string,
    name: string | null,
    expected?: string | null,
    contextId?: string | null,
    options?: CompareAndSetConversationNameOptions
  ): Promise<AgentSessionRecord | null> {
    const run = this.conversationNameQueue.then(() => {
      if (
        options?.expectedUserNameRevision !== undefined &&
        this.userNameRevision(sessionId) !== options.expectedUserNameRevision
      ) {
        return null
      }
      return this.commitRecordCommand(
        sessionId,
        createNameIfCurrentCommand(name, expected, contextId, options)
      )
    })
    this.conversationNameQueue = run.catch(() => {})
    return run
  }

  protected async drainRecordQueue(): Promise<void> {
    for (;;) {
      const nameTail = this.conversationNameQueue
      await nameTail
      await this.transactions.drain()
      if (this.conversationNameQueue === nameTail) {
        return
      }
    }
  }
}

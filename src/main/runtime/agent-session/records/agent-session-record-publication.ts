import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionBotLaunchOptionsMerge } from './agent-session-record-options'
import type { AgentSessionStoreCommand } from './agent-session-store-command'
import type { AgentSessionStoreTransactions } from './agent-session-store-transactions'
import type { AgentSessionRecordCommand } from './agent-session-record-command'

export abstract class AgentSessionRecordPublication {
  constructor(protected readonly transactions: AgentSessionStoreTransactions) {}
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

  mergeBotLaunchOptions = (
    args: AgentSessionBotLaunchOptionsMerge,
    check?: (record: AgentSessionRecord) => void
  ) =>
    this.commitRecordCommand(args.sessionId, { kind: 'merge-bot-launch-options', args }, () => {
      const current = this.transactions.state.records.get(args.sessionId)
      if (current) {
        check?.(current)
      }
    })
}

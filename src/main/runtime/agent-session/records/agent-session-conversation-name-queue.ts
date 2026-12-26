import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStoreTransactions } from './agent-session-store-transactions'
import {
  createNameIfCurrentCommand,
  type AgentSessionUserNameExpectation,
  type AgentSessionUserNameWrite,
  type CompareAndSetConversationNameOptions
} from './agent-session-record-conversation-name'

/** Serializes user-name writes with compare-and-set name generations and tracks user-name revisions. */
export class AgentSessionConversationNameQueue {
  private queue: Promise<unknown> = Promise.resolve()
  private readonly userNameRevisions = new Map<string, number>()

  constructor(private readonly transactions: AgentSessionStoreTransactions) {}

  userNameRevision = (sessionId: string): number => this.userNameRevisions.get(sessionId) ?? 0

  setUserConversationName(
    sessionId: string,
    name: string,
    write: AgentSessionUserNameWrite,
    expectation?: AgentSessionUserNameExpectation
  ): Promise<{ record: AgentSessionRecord; applied: boolean; changed: boolean }> {
    const run = this.queue.then(async () => {
      const result = await this.transactions.record(sessionId, {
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
    this.queue = run.catch(() => {})
    return run
  }

  compareAndSetConversationName(
    sessionId: string,
    name: string | null,
    expected?: string | null,
    contextId?: string | null,
    options?: CompareAndSetConversationNameOptions
  ): Promise<AgentSessionRecord | null> {
    const run = this.queue.then(() => {
      if (
        options?.expectedUserNameRevision !== undefined &&
        this.userNameRevision(sessionId) !== options.expectedUserNameRevision
      ) {
        return null
      }
      return this.transactions.record(
        sessionId,
        createNameIfCurrentCommand(name, expected, contextId, options)
      )
    })
    this.queue = run.catch(() => {})
    return run
  }

  async drain(): Promise<void> {
    for (;;) {
      const tail = this.queue
      await tail
      await this.transactions.drain()
      if (this.queue === tail) {
        return
      }
    }
  }
}

// Runs the retries recovery finds owed (external-conversation-reply-retry): each attempt once per
// process, at its due time, and only while the journal still shows the row owed to it.
import type { AgentJournalConnectorClaim } from '../../shared/agent-session/journal/agent-journal-bot-message-fields'
import type { JournalConnectorReplyCut } from '../../shared/agent-session/journal/journal-connector-reply'
import type { RowRetry } from './external-conversation-reply-evidence'
import {
  connectorRetryOf,
  connectorRetryOperationId,
  type ConnectorRetry,
  type ConnectorRetryEvidence
} from './external-conversation-reply-retry'

export type ConnectorRetryDeps = {
  /** "Resume work on restart": with it off, a cut turn waits for the person, as at launch. */
  continueCuts: () => boolean
  /** Sends the chat's kept card now, under this operation id. */
  sendCard: (sessionId: string, cardId: string, operationId: string) => Promise<unknown>
  /** Sends the restart continuation carrying this claim, under this operation id. */
  sendContinuation: (
    sessionId: string,
    claim: AgentJournalConnectorClaim,
    operationId: string
  ) => Promise<unknown>
}

export class ConnectorReplyRetries {
  // Attempts this process made. One the journal never recorded (refused, thrown before admission,
  // nothing left to claim) is not made again: the row's end is final then.
  private readonly spent = new Set<string>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly deps: ConnectorRetryDeps,
    private readonly claimFor: (
      sessionId: string,
      cut: JournalConnectorReplyCut
    ) => Promise<AgentJournalConnectorClaim | undefined>,
    /** Settles the chat again: at a retry's due time, and after one was sent. */
    private readonly wake: (sessionId: string) => void,
    private readonly now: () => number = Date.now
  ) {}

  /** One settle pass: the retry each ending row owes, and `run` to act on those due. */
  pass(
    sessionId: string,
    evidence: ConnectorRetryEvidence
  ): { retry: RowRetry; run: () => Promise<void> } {
    const owed = new Map<string, ConnectorRetry>()
    const now = this.now()
    const retry: RowRetry = (row, cause) => {
      const verdict = connectorRetryOf(row, cause, evidence, {
        now,
        continueCuts: this.deps.continueCuts()
      })
      if (verdict === null) {
        return false
      }
      if (verdict === 'waits') {
        return true
      }
      const key = keyOf(sessionId, verdict)
      if (this.spent.has(key)) {
        return false
      }
      owed.set(key, verdict)
      return true
    }
    const run = async () => {
      const due = [...owed].filter(([, plan]) => plan.dueAt <= now)
      for (const [key, plan] of due) {
        this.spent.add(key)
        await this.send(sessionId, plan)
      }
      const later = [...owed.values()].filter((plan) => plan.dueAt > now)
      if (due.length > 0) {
        this.wake(sessionId)
      } else if (later.length > 0) {
        this.schedule(sessionId, Math.min(...later.map((plan) => plan.dueAt)) - now)
      }
    }
    return { retry, run }
  }

  dispose(): void {
    this.timers.forEach((timer) => clearTimeout(timer))
    this.timers.clear()
  }

  private async send(sessionId: string, plan: ConnectorRetry): Promise<void> {
    const operationId = connectorRetryOperationId(sessionId, plan)
    try {
      if (plan.kind === 'card') {
        await this.deps.sendCard(sessionId, plan.cardId, operationId)
        return
      }
      // Claimed in the continuation's own admission; nothing owed is nothing sent.
      const claim = await this.claimFor(sessionId, { turnId: plan.cutTurnId, kind: 'restart' })
      if (claim) {
        await this.deps.sendContinuation(sessionId, claim, operationId)
      }
    } catch (error) {
      console.warn('[connector] an automatic retry could not be sent', error)
    }
  }

  private schedule(sessionId: string, delayMs: number): void {
    clearTimeout(this.timers.get(sessionId))
    const timer = setTimeout(
      () => {
        this.timers.delete(sessionId)
        this.wake(sessionId)
      },
      Math.max(0, delayMs)
    )
    timer.unref?.()
    this.timers.set(sessionId, timer)
  }
}

const keyOf = (sessionId: string, plan: ConnectorRetry): string =>
  JSON.stringify([
    sessionId,
    plan.kind,
    plan.kind === 'card' ? plan.cardId : plan.cutTurnId,
    plan.attempt
  ])

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  agentSessionFailureFact,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { AcpAgentError } from '../transport/acp-errors'
import type { PromptResponse } from '../generated/acp-protocol.generated'
import type {
  AcpSteerMode,
  AcpStructuredTurnsDeps,
  AcpTurnSend
} from './acp-turn-dispatch-contract'

type Steer = { send: AcpTurnSend; mode: AcpSteerMode | 'wait' }
const steeringReply = lazyZodSchema(() =>
  z.looseObject({ outcome: z.enum(['injected', 'promptRequired', 'failed']) })
)

/** The provider keeps custody from admission through injection or the next prompt. */
export class AcpPendingSteers {
  readonly unsettled = new Set<string>()
  private readonly queue: Steer[] = []
  private inFlight: AcpTurnSend | null = null
  private stopped = 0
  private ended = false
  // A steer that took a turn over before the turn's row opened joins it once the row opens.
  private joining: { clientMessageId: string; opener: string } | null = null
  private watchingOpens = false

  constructor(
    private readonly deps: Pick<
      AcpStructuredTurnsDeps,
      'connection' | 'steeringSessionId' | 'settle' | 'agentName' | 'lane'
    >,
    private readonly turns: {
      /** A prompt runs, or a model command owns the prompt slot. */
      busy: () => boolean
      joinableTurn: () => AgentJournalItemIdentity | null
      start: (send: AcpTurnSend) => void
      cancel: () => void
      onSettled: () => void
    }
  ) {}

  get held(): boolean {
    return this.queue.length > 0 || this.inFlight !== null
  }

  submit(send: AcpTurnSend, steer: AcpSteerMode): void {
    // Without the extension a mid-turn send keeps the cancel steer the host chose it for.
    const mode = this.deps.steeringSessionId === undefined ? 'cancel' : steer
    this.queue.push({ send, mode })
    if (mode === 'cancel' && this.turns.busy()) {
      this.turns.cancel()
    } else {
      this.advance()
    }
  }

  advance(): void {
    const next = this.queue[0]
    if (!next || this.inFlight || this.ended) {
      return
    }
    if (!this.turns.busy()) {
      this.queue.shift()
      this.turns.start(next.send)
    } else if (next.mode === 'cancel') {
      this.turns.cancel()
    } else if (next.mode !== 'wait') {
      const turn = this.turns.joinableTurn()
      const sessionId = this.deps.steeringSessionId
      if (turn && sessionId !== undefined) {
        this.queue.shift()
        this.inFlight = next.send
        void this.inject(next.send, sessionId, turn)
      }
    }
  }

  /** Without the extension a steer cancels the running prompt; that prompt's turn then continues
   *  as the steer's prompt, which joins it as a steer the way an injection does, so the turn ends
   *  once, answering both. A Stop withdraws held steers first, so a stopped turn ends as before.
   *  `finish` settles the cancelled prompt and starts the next; false: the turn ends here. */
  handOff(cancelled: AcpTurnSend, result: PromptResponse, finish: () => void): boolean {
    const next = this.queue[0]
    const { translator } = this.deps.lane
    if (
      result.stopReason !== 'cancelled' ||
      next?.mode !== 'cancel' ||
      this.inFlight ||
      this.ended ||
      !translator.handOffPrompt(cancelled.clientMessageId)
    ) {
      return false
    }
    this.accept(cancelled.clientMessageId)
    finish()
    const opener = translator.promptTakenOver(next.send.clientMessageId)
    if (opener !== null) {
      this.joining = { clientMessageId: next.send.clientMessageId, opener }
      this.joinTurn()
    }
    return opener !== null
  }

  private joinTurn(): void {
    const { lane } = this.deps
    const joining = this.joining
    const turn = joining && lane.promptTurnIdentity(joining.opener)
    if (joining && turn) {
      this.joining = null
      this.accept(joining.clientMessageId, turn)
    } else if (joining && !this.watchingOpens) {
      this.watchingOpens = true
      lane.onTurnOpened(() => this.joinTurn())
    }
  }

  accept(clientMessageId: string, turn?: AgentJournalItemIdentity): void {
    if (this.unsettled.delete(clientMessageId)) {
      this.deps.settle({
        clientMessageId,
        providerIdentity: { provider: 'orca', clientMessageId },
        ...(turn ? { answeredInTurn: { turn, via: 'steer' } } : {})
      })
    }
  }

  unknown(clientMessageId: string, reason: string): void {
    if (this.unsettled.delete(clientMessageId)) {
      this.deps.settle({ clientMessageId, state: 'unknown', reason })
    }
  }

  reject(clientMessageId: string, fact: SubmissionRejectionFact): void {
    if (this.unsettled.delete(clientMessageId)) {
      this.deps.settle({
        clientMessageId,
        state: 'rejected',
        ...agentSessionFailureWords(fact, { surface: 'rejection', agentName: this.deps.agentName })
      })
    }
  }

  stop(): boolean {
    this.stopped += 1
    return this.withdraw(agentSessionFailureFact('cancelled', { neverReachedAgent: true }))
  }

  end(reason: string, recycled = false): void {
    this.ended = true
    this.withdraw(
      agentSessionFailureFact(
        recycled ? 'notDelivered' : 'providerExited',
        recycled ? { neverReachedAgent: true } : undefined
      )
    )
    if (this.inFlight) {
      this.unknown(this.inFlight.clientMessageId, reason)
      this.inFlight = null
    }
  }

  private withdraw(fact: SubmissionRejectionFact): boolean {
    const withdrawn = this.queue.splice(0)
    for (const { send } of withdrawn) {
      this.reject(send.clientMessageId, fact)
    }
    return withdrawn.length > 0
  }

  private async inject(
    send: AcpTurnSend,
    sessionId: string,
    turn: AgentJournalItemIdentity
  ): Promise<void> {
    const stop = this.stopped
    const { clientMessageId, prompt } = send
    let outcome: 'injected' | 'promptRequired' | 'failed' | 'unknown' = 'unknown'
    try {
      const reply = steeringReply.safeParse(
        await this.deps.connection.requestExtension('_session/steering', { sessionId, prompt })
      )
      outcome = reply.success ? reply.data.outcome : 'failed'
    } catch (error) {
      // Only the agent's own refusal proves the send was not injected; a lost reply may have been.
      outcome = error instanceof AcpAgentError ? 'failed' : 'unknown'
    }
    if (this.inFlight !== send) {
      return
    }
    this.inFlight = null
    if (outcome === 'injected') {
      this.accept(clientMessageId, turn)
    } else if (outcome === 'unknown') {
      // Resending could deliver it twice.
      this.unknown(clientMessageId, 'ACP steering reply was lost')
    } else if (stop !== this.stopped) {
      this.reject(
        clientMessageId,
        agentSessionFailureFact('cancelled', { neverReachedAgent: true })
      )
    } else {
      // Keep the same submission ahead of newer steers; it waits for the turn to end, uncancelled.
      this.queue.unshift({ send, mode: 'wait' })
    }
    this.advance()
    this.turns.onSettled()
  }
}

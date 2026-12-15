import { z } from 'zod'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { acpSteerCommandText } from '../../../shared/agent-session/requests/acp-command-text'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  agentSessionFailureFact,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalMessageItem,
  AgentJournalNotAnswered
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AcpAgentError } from '../transport/acp-errors'
import type {
  AcpSteerMode,
  AcpStructuredTurnsDeps,
  AcpTurnSend
} from './acp-turn-dispatch-contract'

export function acpSteerCommand(session: AcpStructuredSession, body: AgentJournalMessageItem) {
  const { options, connection } = session
  const text =
    options.hasSteerCommand && session.turns.running ? acpSteerCommandText(body) : undefined
  if (!text) {
    return undefined
  }
  return () => {
    if (!options.hasSteerCommand || !connection.sideCommand) {
      return undefined
    }
    const receipt = options.dialect.steerCommand?.receipt(text)
    options.steerReceipt = receipt
    const clear = () => {
      if (options.steerReceipt === receipt) {
        options.steerReceipt = undefined
      }
    }
    try {
      return connection.sideCommand(`/steer ${text}`, 30_000, clear).finally(clear)
    } catch (error) {
      clear()
      throw error
    }
  }
}

type Steer = { send: AcpTurnSend; mode: AcpSteerMode | 'wait' }
// Real OMP answers _session/steering with promptRequired 2-22 ms before session/prompt settles.
// Give an ending turn a 1.5 s grace (~70x margin) to finish as success before cancelling a stuck turn.
export const ACP_PROMPT_REQUIRED_GRACE_MS = 1_500
const steeringReply = lazyZodSchema(() =>
  z.looseObject({ outcome: z.enum(['injected', 'promptRequired', 'failed']) })
)

/** The provider keeps custody from admission through injection or the next prompt. */
export class AcpPendingSteers {
  readonly unsettled = new Set<string>()
  private readonly queue: Steer[] = []
  private inFlight: AcpTurnSend | null = null
  private promptRequiredTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = 0
  private ended = false

  constructor(
    private readonly deps: Pick<
      AcpStructuredTurnsDeps,
      'connection' | 'steeringSessionId' | 'dialect' | 'settle' | 'agentName'
    >,
    private readonly turns: {
      /** A prompt runs, or a model command owns the prompt slot. */
      busy: () => boolean
      joinableTurn: () => AgentJournalItemIdentity | null
      start: (send: AcpTurnSend) => void
      cancel: () => void
      canPromptSteer?: () => boolean
      launchPromptSteer?: (send: AcpTurnSend) => void
      /** Remaining ms to defer a promptRequired cancel while the active turn still has live work. */
      liveWorkWaitMs?: () => number
      onSettled: () => void
    }
  ) {}

  get held(): boolean {
    return this.queue.length > 0 || this.inFlight !== null
  }

  submit(send: AcpTurnSend, steer: AcpSteerMode): void {
    // Concurrent-prompt dialects steer via session/prompt without cancelling the active turn.
    const mode =
      this.deps.dialect?.promptSteers === true
        ? 'wait'
        : this.deps.steeringSessionId === undefined && !send.steerCommand
          ? 'cancel'
          : steer
    this.queue.push({ send, mode })
    if (mode === 'cancel' && this.turns.busy()) {
      this.turns.cancel()
    } else {
      this.advance()
    }
  }

  advance(): void {
    while (this.queue.length > 0 && !this.inFlight && !this.ended) {
      const next = this.queue[0]!
      if (!this.turns.busy()) {
        this.clearPromptRequiredTimer()
        this.queue.shift()
        if (this.rejectIfBlocked(next.send)) {
          continue
        }
        this.turns.start(next.send)
        return
      }
      if (this.turns.canPromptSteer?.()) {
        this.clearPromptRequiredTimer()
        // Every waiting message goes out, in order, while the agent takes them.
        let steer: Steer | undefined = next
        do {
          this.queue.shift()
          if (!this.rejectIfBlocked(steer.send)) {
            this.turns.launchPromptSteer?.(steer.send)
          }
          steer = this.queue[0]
        } while (steer && this.turns.canPromptSteer?.())
        return
      }
      if (next.mode === 'cancel') {
        this.clearPromptRequiredTimer()
        this.turns.cancel()
        return
      }
      if (next.mode !== 'wait') {
        const turn = this.turns.joinableTurn()
        const sessionId = this.deps.steeringSessionId
        if (turn && (sessionId !== undefined || next.send.steerCommand)) {
          this.queue.shift()
          if (this.rejectIfBlocked(next.send)) {
            continue
          }
          this.inFlight = next.send
          void this.inject(next.send, next.mode, sessionId, turn)
        }
      }
      return
    }
  }

  private rejectIfBlocked(send: AcpTurnSend): boolean {
    const refusal = send.rejectBeforeStart?.()
    if (!refusal) {
      return false
    }
    this.reject(send.clientMessageId, refusal)
    this.turns.onSettled()
    return true
  }

  accept(
    clientMessageId: string,
    turn?: AgentJournalItemIdentity,
    notAnswered?: AgentJournalNotAnswered
  ): void {
    if (this.unsettled.delete(clientMessageId)) {
      this.deps.settle({
        clientMessageId,
        providerIdentity: { provider: 'orca', clientMessageId },
        ...(turn ? { answeredInTurn: { turn, via: 'steer' } } : {}),
        ...(notAnswered ? { notAnswered } : {})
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
    this.clearPromptRequiredTimer()
    return this.withdraw(agentSessionFailureFact('cancelled', { neverReachedAgent: true }))
  }

  end(reason: string, recycled = false): void {
    this.ended = true
    this.clearPromptRequiredTimer()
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
    mode: 'mail' | 'steer',
    sessionId: string | undefined,
    turn: AgentJournalItemIdentity
  ): Promise<void> {
    const stop = this.stopped
    const { clientMessageId, prompt } = send
    let outcome: 'injected' | 'promptRequired' | 'failed' | 'unknown' = 'unknown'
    try {
      if (send.steerCommand) {
        const command = send.steerCommand()
        if (!command) {
          outcome = 'failed'
        } else if ((await command).stopReason === 'end_turn') {
          outcome = 'injected'
        }
      } else {
        const reply = steeringReply.safeParse(
          await this.deps.connection.requestExtension('_session/steering', { sessionId, prompt })
        )
        if (reply.success) {
          outcome = reply.data.outcome
        } else if (mode === 'mail') {
          outcome = 'failed'
        }
      }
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
      this.unknown(clientMessageId, 'ACP steering delivery could not be confirmed')
    } else if (stop !== this.stopped) {
      this.reject(
        clientMessageId,
        agentSessionFailureFact('cancelled', { neverReachedAgent: true })
      )
    } else {
      // Keep the same submission ahead of newer steers. Mail waits uncancelled; a refused Steer
      // cancels immediately; promptRequired waits out a short settle grace before cancelling.
      const entry: Steer = {
        send,
        mode: mode === 'steer' && outcome === 'failed' ? 'cancel' : 'wait'
      }
      this.queue.unshift(entry)
      this.advance()
      if (
        mode === 'steer' &&
        outcome === 'promptRequired' &&
        !this.ended &&
        this.queue[0] === entry
      ) {
        this.armPromptRequiredCancel(entry)
      }
      this.turns.onSettled()
      return
    }
    this.advance()
    this.turns.onSettled()
  }

  private armPromptRequiredCancel(entry: Steer, delay = ACP_PROMPT_REQUIRED_GRACE_MS): void {
    this.clearPromptRequiredTimer()
    this.promptRequiredTimer = setTimeout(() => {
      this.promptRequiredTimer = null
      if (this.ended || this.queue[0] !== entry) {
        return
      }
      // Defer cancel while an open tool call or recent session/update proves the turn is still live.
      const waitMs = this.turns.liveWorkWaitMs?.() ?? 0
      if (waitMs > 0) {
        this.armPromptRequiredCancel(entry, waitMs)
        return
      }
      entry.mode = 'cancel'
      this.advance()
    }, delay)
  }

  private clearPromptRequiredTimer(): void {
    clearTimeout(this.promptRequiredTimer ?? undefined)
    this.promptRequiredTimer = null
  }
}

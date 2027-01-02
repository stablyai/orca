import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { acpSteerCommandText } from '#shared/agent-session/requests/acp-command-text'
import {
  agentSessionFailureFact,
  type SubmissionRejectionFact
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalMessageItem,
  AgentJournalNotAnswered
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AcpSteeringOutcome } from '../acp-dialects/acp-steering-dialect'
import { AcpAgentError } from '../transport/acp-errors'
import type {
  AcpSteerMode,
  AcpStructuredTurnsDeps,
  AcpTurnSend
} from './acp-turn-dispatch-contract'

function undelivered() {
  return agentSessionFailureFact('notDelivered', { neverReachedAgent: true })
}

/** A /model prompt takes the steering slot by cancelling the running prompt. */
export function refuseLiveModelCommand(): never {
  throw new AgentSessionOptionRejectedError('notDelivered', 'optionRejected', undelivered())
}

export function canSteerAcpMail(session: AcpStructuredSession): boolean {
  return (
    session.turns.steersMail ||
    (session.options.hasSteerCommand &&
      session.options.steerCommandPreservesMail &&
      !!session.connection.sideCommand)
  )
}

// A side command must carry the entire prepared notice, including its reply instructions.
function mailSteerText(prompt: AcpTurnSend['prompt']): string | undefined {
  const [block] = prompt
  return prompt.length === 1 && block?.type === 'text' ? block.text : undefined
}

export function acpSteerCommand(
  session: AcpStructuredSession,
  body: AgentJournalMessageItem,
  mailPrompt?: AcpTurnSend['prompt']
): AcpTurnSend['steerCommand'] {
  const { options, connection } = session
  if (!options.hasSteerCommand || !session.turns.running) {
    return undefined
  }
  if (mailPrompt && !options.steerCommandPreservesMail) {
    return undefined
  }
  const text = mailPrompt ? mailSteerText(mailPrompt) : acpSteerCommandText(body)
  if (!text) {
    return undefined
  }
  return async () => {
    const command = options.dialect.steerCommand
    if (!command || !options.hasSteerCommand || !connection.sideCommand) {
      return 'failed'
    }
    const expected = command.receipt(text)
    let outcome: 'injected' | 'queued' | 'failed' | undefined
    const consume = (chunk: string) => {
      if (chunk === expected || chunk === `${expected}\n`) {
        outcome = 'injected'
        return true
      }
      if (!mailPrompt || outcome) {
        return false
      }
      outcome = command.mailReply(chunk)
      return outcome !== undefined
    }
    options.consumeSteerReceipt = consume
    const clear = () => {
      if (options.consumeSteerReceipt === consume) {
        options.consumeSteerReceipt = undefined
      }
    }
    try {
      const reply = await connection.sideCommand(`/steer ${text}`, 30_000, clear)
      if (reply.stopReason !== 'end_turn') {
        return 'unknown'
      }
      return mailPrompt ? (outcome ?? 'unknown') : 'injected'
    } finally {
      clear()
    }
  }
}

type Steer = { send: AcpTurnSend; mode: AcpSteerMode | 'deferredMail' }
// Real OMP answers _session/steering with promptRequired 2-22 ms before session/prompt settles.
// Give an ending turn a 1.5 s grace (~70x margin) to finish as success before cancelling a stuck turn.
export const ACP_PROMPT_REQUIRED_GRACE_MS = 1_500

/** The provider keeps custody from admission through injection or the next prompt. */
export class AcpPendingSteers {
  readonly unsettled = new Set<string>()
  private readonly queue: Steer[] = []
  private inFlight: AcpTurnSend | null = null
  private promptRequiredTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = 0
  private ended = false

  constructor(
    private readonly deps: AcpStructuredTurnsDeps,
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
      /** The prompt only waits for input, so mail may cancel it. */
      waitsForInput?: () => boolean
      onSettled: () => void
    }
  ) {}

  get held(): boolean {
    return this.queue.length > 0 || this.inFlight !== null
  }

  get canSteerPastMail(): boolean {
    return (
      !this.inFlight &&
      this.queue.length > 0 &&
      this.queue.every((entry) => entry.mode === 'deferredMail') &&
      !!this.turns.joinableTurn()
    )
  }

  submit(send: AcpTurnSend, steer: AcpSteerMode): void {
    const mode = this.pendingMode(send, steer)
    this.queue.push({ send, mode })
    if (mode === 'cancel' && this.turns.busy()) {
      this.turns.cancel()
    } else {
      this.advance()
    }
  }

  private pendingMode(send: AcpTurnSend, mode: AcpSteerMode): Steer['mode'] {
    if (this.deps.dialect?.promptSteers) {
      return 'wait'
    }
    if (mode === 'mail' && this.deps.dialect?.steerCommand && !send.steerCommand) {
      return 'deferredMail'
    }
    return this.cancelsToSteer(send, mode) ? 'cancel' : mode
  }

  private cancelsToSteer(send: AcpTurnSend, mode: AcpSteerMode): boolean {
    if (
      mode === 'mail' &&
      send.automaticRelease &&
      this.deps.dialect?.inputWait &&
      !this.turns.waitsForInput?.()
    ) {
      // The wait ended while this mail was prepared; only a person may cut working turns.
      return false
    }
    return !this.deps.steering && !this.deps.steeringUnconfirmed && !send.steerCommand
  }

  /** Held steers join the running turn now, or interrupt it when the agent turned out not to steer. */
  settleSteering(steering: AcpStructuredTurnsDeps['steering']): void {
    this.deps.steering = steering
    this.deps.steeringUnconfirmed = false
    this.advance()
    if (steering && this.turns.busy()) {
      // Mail the host kept for the turn's end can join it now.
      this.deps.onQueueBoundary?.()
    }
  }

  /** The opened turn may be the one a held steer waited to join. */
  turnOpened(): void {
    if (this.deps.steering && this.held && this.turns.joinableTurn()) {
      this.advance()
    }
  }

  advance(): void {
    while (this.queue.length > 0 && !this.inFlight && !this.ended) {
      const next = this.queue[0]!
      if (!this.turns.busy()) {
        this.clearPromptRequiredTimer()
        this.queue.shift()
        if (this.rejectIfBlocked(next.send, next.mode)) {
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
      if (next.mode === 'deferredMail') {
        // A person's steer may already be waiting when a mail command is refused.
        const index = this.queue.findIndex((entry) => entry.mode !== 'deferredMail')
        const command = this.queue[index]
        if (command?.mode !== 'steer' || !command.send.steerCommand || !this.turns.joinableTurn()) {
          return
        }
        this.queue.splice(index, 1)
        this.queue.unshift(command)
        continue
      }
      if (next.mode !== 'wait' && this.cancelsToSteer(next.send, next.mode)) {
        next.mode = 'cancel'
      }
      if (next.mode === 'cancel') {
        this.clearPromptRequiredTimer()
        this.turns.cancel()
        return
      }
      if (next.mode !== 'wait') {
        const turn = this.turns.joinableTurn()
        if (turn && (this.deps.steering || next.send.steerCommand)) {
          this.queue.shift()
          if (this.rejectIfBlocked(next.send)) {
            continue
          }
          this.inFlight = next.send
          void this.inject(next.send, next.mode, turn)
        }
      }
      return
    }
  }

  private rejectIfBlocked(send: AcpTurnSend, starting?: Steer['mode']): boolean {
    // Only an interrupt-only send intentionally starts a prompt after the named turn ends.
    const changed =
      send.liveTurnId !== undefined &&
      (starting ? starting !== 'cancel' : send.liveTurnId !== this.deps.lane.openTurnId)
    const refusal = changed ? undelivered() : send.rejectBeforeStart?.()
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
    turn: AgentJournalItemIdentity
  ): Promise<void> {
    const stop = this.stopped
    const { clientMessageId } = send
    let outcome: AcpSteeringOutcome | 'queued' | 'unknown' = 'unknown'
    try {
      if (send.steerCommand) {
        outcome = await send.steerCommand()
      } else if (this.deps.steering) {
        const { protocol, sessionId } = this.deps.steering
        const reply = await protocol.steer(this.deps.connection, sessionId, send)
        outcome = reply ?? (mode === 'mail' ? 'failed' : 'unknown')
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
    } else if (outcome === 'queued') {
      this.accept(clientMessageId)
    } else if (outcome === 'unknown') {
      // Resending could deliver it twice.
      this.unknown(clientMessageId, 'ACP steering delivery could not be confirmed')
    } else if (send.liveTurnId !== undefined) {
      this.reject(clientMessageId, undelivered())
    } else if (stop !== this.stopped) {
      this.reject(
        clientMessageId,
        agentSessionFailureFact('cancelled', { neverReachedAgent: true })
      )
    } else {
      // Deferred command mail keeps its place for the next prompt without cancelling this turn.
      const entry: Steer = {
        send,
        mode:
          mode === 'mail' && send.steerCommand
            ? 'deferredMail'
            : mode === 'steer' && outcome === 'failed'
              ? 'cancel'
              : 'wait'
      }
      this.queue.unshift(entry)
      this.advance()
      if (entry.mode === 'deferredMail' && this.canSteerPastMail) {
        this.deps.onQueueBoundary?.()
      }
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

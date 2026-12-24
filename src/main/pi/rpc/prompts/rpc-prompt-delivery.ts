import { liveInputNotDelivered } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import {
  agentSessionFailureFact,
  type SubmissionRejectionFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionDispatchOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import type { JsonlRpcRecord } from '../../../jsonl-rpc/peer'
import { JsonlRpcResponseError } from '../../../jsonl-rpc/peer-reply'
import { piRpcPromptReplySchema } from '../rpc-protocol'
import { PI_RPC_PEER_OPTIONS } from './rpc-prompt'
import { MISSING_KEY_PREFIX, piRpcFailureFact } from './rpc-provider-failure'

type Submission = {
  id: string
  at: number
  frame?: JsonlRpcRecord
  /** Kept until Pi reads the prompt, so it can be written again after `clear_queue`. */
  unread?: JsonlRpcRecord
  bytes: number
  accepted: boolean
  /** Rows Pi sent while running this prompt's command, before its reply; they follow its opener. */
  held: ProviderTimelineEvent[]
  retries: number
  canWrite?: () => boolean
  /** Retain sign-in refusal until resubmission. */
  signInRefusal?: string
}
type DeliveryDeps = {
  send: (frame: JsonlRpcRecord) => Promise<void>
  accepted: (id: string, at: number, held: readonly ProviderTimelineEvent[]) => void
  commandOnly: () => void
  rejectedAfterAcceptance: (fact: SubmissionRejectionFact) => void
  settled: (id: string, outcome: AgentSessionDispatchOutcome) => void
  failed: (error: Error) => void
  beforeWrite?: () => void
  /** Pi refused an unaccepted prompt; rows it held have no opener to follow. */
  refused?: (held: readonly ProviderTimelineEvent[]) => void
}

function piRejection(fact: SubmissionRejectionFact): AgentSessionDispatchOutcome {
  return {
    state: 'rejected',
    ...agentSessionFailureWords(fact, { agentName: 'Pi', surface: 'rejection' })
  }
}

export class PiRpcPromptDelivery {
  private readonly acknowledgements: Submission[] = []
  private readonly waiting: Submission[] = []
  private readonly retries = new Set<ReturnType<typeof setTimeout>>()
  private readonly pending = new Set<Submission>()
  private heldBytes = 0
  private ended = false
  constructor(private readonly deps: DeliveryDeps) {}
  get holdsDispatch(): boolean {
    return this.waiting.length > 0 || this.retries.size > 0
  }
  get hasPendingAcknowledgement(): boolean {
    return this.acknowledgements.length > 0
  }

  async submit(
    id: string,
    at: number,
    frame: JsonlRpcRecord,
    before?: (() => Promise<void>) & { canWrite?: () => boolean }
  ): Promise<AgentSessionDispatchOutcome> {
    if (this.ended) {
      throw new Error('Pi prompt queue unavailable')
    }
    const bytes = Buffer.byteLength(JSON.stringify(frame))
    if (
      this.pending.size >= 128 ||
      this.heldBytes + bytes > PI_RPC_PEER_OPTIONS.maxQueuedWriteBytes
    ) {
      return {
        state: 'rejected',
        ...agentSessionFailureWords(agentSessionFailureFact('queueFull'), {
          agentName: 'Pi',
          surface: 'rejection'
        })
      }
    }
    const canWrite = before?.canWrite
    const submission: Submission = {
      id,
      at,
      frame,
      unread: frame,
      bytes,
      accepted: false,
      held: [],
      retries: 0,
      canWrite
    }
    this.pending.add(submission)
    this.heldBytes += bytes
    try {
      await before?.()
      if (this.ended) {
        throw new Error('Pi ended before writing the prompt')
      }
      if (canWrite && !canWrite()) {
        this.remove(submission)
        return liveInputNotDelivered()
      }
      this.deps.beforeWrite?.()
      this.acknowledgements.push(submission)
      this.waiting.push(submission)
      await this.deps.send(frame)
      return { state: 'admitted' }
    } catch {
      this.remove(submission)
      this.deps.refused?.(submission.held)
      return { state: 'unknown', reason: 'Pi prompt write did not settle' }
    }
  }

  /** Pi runs a prompt's extension command before replying to it, so rows sent meanwhile join that prompt. */
  hold(events: readonly ProviderTimelineEvent[]): boolean {
    const submission = this.waiting[0]
    submission?.held.push(...events)
    return submission !== undefined
  }

  /** Prompts Pi has not read, oldest first. */
  unread(): { id: string; frame: JsonlRpcRecord }[] {
    return this.waiting.flatMap(({ id, unread }) => (unread ? [{ id, frame: unread }] : []))
  }

  /** Pi echoes prompts in the order it reads them; these are written again, behind all others. */
  requeue(ids: readonly string[]): void {
    for (const id of ids) {
      const index = this.waiting.findIndex((submission) => submission.id === id)
      if (index !== -1) {
        this.waiting.push(...this.waiting.splice(index, 1))
      }
    }
  }

  /** A prompt cleared from Pi's queue that could not be written again. */
  abandon(id: string, error: unknown): void {
    const submission = this.waiting.find((each) => each.id === id)
    if (!submission) {
      return
    }
    this.removeWaiting(submission)
    submission.unread = undefined
    this.releaseFrame(submission)
    this.finishIfConsumed(submission)
    // Only Pi's own refusal proves it did not take the prompt.
    if (error instanceof JsonlRpcResponseError) {
      const fact = piRpcFailureFact(error.message, 'providerRejected')
      this.deps.settled(id, piRejection({ ...fact, neverReachedAgent: true }))
    } else {
      this.deps.settled(id, { state: 'unknown', reason: 'Pi prompt write did not settle' })
    }
    this.deps.refused?.(submission.held)
  }

  consumeNext(): boolean {
    const submission = this.waiting[0]
    if (!submission) {
      return false
    }
    this.accept(submission)
    return true
  }

  reply(frame: JsonlRpcRecord): void {
    const reply = piRpcPromptReplySchema.parse(frame)
    const submission = this.acknowledgements.shift()
    if (!submission) {
      throw new Error('Pi prompt reply has no request')
    }
    if (!reply.success) {
      const error = reply.error ?? 'Pi rejected the prompt'
      const fact = piRpcFailureFact(error, 'providerRejected')
      if (
        !submission.accepted &&
        error.startsWith(MISSING_KEY_PREFIX) &&
        submission.retries++ < 8
      ) {
        submission.signInRefusal = error
        this.removeWaiting(submission)
        const timer = setTimeout(() => {
          this.retries.delete(timer)
          if (this.ended) {
            return
          }
          const frame = submission.frame
          if (!frame) {
            this.deps.failed(new Error('Pi retry lost its unaccepted prompt'))
            return
          }
          if (submission.canWrite && !submission.canWrite()) {
            this.remove(submission)
            this.deps.settled(submission.id, liveInputNotDelivered())
            // No retry ran. Leave the existing turn's idle confirmation intact.
            if (submission.held.length) {
              this.deps.refused?.(submission.held)
            }
            return
          }
          submission.signInRefusal = undefined
          this.acknowledgements.push(submission)
          this.waiting.push(submission)
          void this.deps
            .send(frame)
            .catch((error: unknown) =>
              this.deps.failed(error instanceof Error ? error : new Error(String(error)))
            )
        }, 250)
        timer.unref()
        this.retries.add(timer)
        return
      }
      this.remove(submission)
      // Pi 0.84+ rejects sign-in before recording a prompt, proving it never reached the agent.
      const settledFact =
        fact.kind === 'notSignedIn' && !submission.accepted
          ? { ...fact, neverReachedAgent: true as const }
          : fact
      this.deps.settled(submission.id, piRejection(settledFact))
      if (submission.accepted) {
        this.deps.rejectedAfterAcceptance(fact)
      } else {
        this.deps.refused?.(submission.held)
      }
      return
    }
    this.releaseFrame(submission)
    if (reply.data?.disposition === 'handled' || reply.data?.agentInvoked === false) {
      this.accept(submission)
      this.deps.commandOnly()
    }
    this.finishIfConsumed(submission)
  }

  end(): void {
    this.ended = true
    for (const timer of this.retries) {
      clearTimeout(timer)
    }
    this.retries.clear()
    for (const submission of this.pending) {
      // No resubmission followed sign-in refusal, so the agent still never received this prompt.
      if (submission.signInRefusal !== undefined) {
        this.deps.settled(
          submission.id,
          piRejection({
            ...piRpcFailureFact(submission.signInRefusal, 'providerRejected'),
            neverReachedAgent: true
          })
        )
      } else if (!submission.accepted) {
        this.deps.settled(submission.id, {
          state: 'unknown',
          reason: 'Pi ended before confirming delivery'
        })
      }
      submission.unread = undefined
      this.releaseFrame(submission)
    }
    this.waiting.length = 0
    this.acknowledgements.length = 0
    this.pending.clear()
  }

  private accept(submission: Submission): void {
    if (submission.accepted) {
      return
    }
    submission.accepted = true
    submission.unread = undefined
    this.removeWaiting(submission)
    this.releaseFrame(submission)
    this.finishIfConsumed(submission)
    this.deps.accepted(submission.id, submission.at, submission.held)
  }
  private remove(submission: Submission): void {
    for (const list of [this.waiting, this.acknowledgements]) {
      const index = list.indexOf(submission)
      if (index !== -1) {
        list.splice(index, 1)
      }
    }
    submission.unread = undefined
    this.releaseFrame(submission)
    this.pending.delete(submission)
  }
  private removeWaiting(submission: Submission): void {
    const index = this.waiting.indexOf(submission)
    if (index !== -1) {
      this.waiting.splice(index, 1)
    }
  }
  private releaseFrame(submission: Submission): void {
    submission.frame = undefined
    // An acknowledged prompt Pi has not read is still retained, so it still counts.
    if (!submission.unread) {
      this.heldBytes -= submission.bytes
      submission.bytes = 0
    }
  }
  private finishIfConsumed(submission: Submission): void {
    if (!this.waiting.includes(submission) && !this.acknowledgements.includes(submission)) {
      this.pending.delete(submission)
    }
  }
}

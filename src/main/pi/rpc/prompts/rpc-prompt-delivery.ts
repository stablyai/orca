import { liveInputNotDelivered } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import {
  agentSessionFailureFact,
  type SubmissionRejectionFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionDispatchOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import type { JsonlRpcRecord } from '../../../jsonl-rpc/peer'
import { piRpcPromptReplySchema } from '../rpc-protocol'
import { parseOmpPromptResult, PI_RPC_PEER_OPTIONS, piPromptRejection } from './rpc-prompt'
import { MISSING_KEY_PREFIX, piRpcFailureFact } from './rpc-provider-failure'

type Submission = {
  id: string
  at: number
  frame?: JsonlRpcRecord
  bytes: number
  accepted: boolean
  requestId?: string
  /** Rows Pi sent while running this prompt's command, before its reply; they follow its opener. */
  held: ProviderTimelineEvent[]
  retries: number
  canWrite?: () => boolean
  /** Retain sign-in refusal until resubmission. */
  signInRefusal?: string
}
type DeliveryDeps = {
  correlated?: boolean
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
type PiRpcPromptReply = ReturnType<typeof piRpcPromptReplySchema.parse>

export class PiRpcPromptDelivery {
  private readonly acknowledgements: Submission[] = []
  private readonly waiting: Submission[] = []
  private readonly retries = new Set<ReturnType<typeof setTimeout>>()
  private readonly pending = new Set<Submission>()
  private readonly correlated = new Map<string, Submission>()
  private nextRequest = 0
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
    const requestId = this.deps.correlated ? `orca-prompt-${++this.nextRequest}` : undefined
    if (requestId) {
      frame = { ...frame, id: requestId }
    }
    const bytes = Buffer.byteLength(JSON.stringify(frame))
    if (
      this.pending.size >= 128 ||
      this.heldBytes + bytes > PI_RPC_PEER_OPTIONS.maxQueuedWriteBytes
    ) {
      return piPromptRejection(agentSessionFailureFact('queueFull'))
    }
    const canWrite = before?.canWrite
    const submission: Submission = {
      id,
      at,
      frame,
      bytes,
      accepted: false,
      held: [],
      retries: 0,
      canWrite,
      ...(requestId ? { requestId } : {})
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
      void (requestId
        ? this.correlated.set(requestId, submission)
        : this.acknowledgements.push(submission))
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

  consumeNext(): boolean {
    const submission = this.waiting[0]
    if (!submission) {
      return false
    }
    this.accept(submission)
    return true
  }

  reply(frame: JsonlRpcRecord): void {
    if (this.deps.correlated) {
      const submission = typeof frame.id === 'string' ? this.correlated.get(frame.id) : undefined
      if (!submission) {
        return
      }
      this.handleReply(submission, piRpcPromptReplySchema.parse(frame))
      return
    }
    const reply = piRpcPromptReplySchema.parse(frame)
    const submission = this.acknowledgements.shift()
    if (!submission) {
      throw new Error('Pi prompt reply has no request')
    }
    this.handleReply(submission, reply)
  }

  result(frame: JsonlRpcRecord): void {
    const parsed = parseOmpPromptResult(frame)
    const submission = parsed ? this.correlated.get(parsed.id) : undefined
    if (!parsed || !submission) {
      return
    }
    if (parsed.outcome.kind === 'error') {
      this.reject(submission, parsed.outcome.message)
    } else if (parsed.outcome.kind === 'aborted' && !submission.accepted) {
      this.reject(submission, 'OMP cancelled the prompt')
    } else if (parsed.outcome.kind === 'aborted' || !submission.accepted) {
      this.completeLocal(submission)
    } else {
      this.remove(submission)
    }
  }

  private handleReply(submission: Submission, reply: PiRpcPromptReply): void {
    if (!reply.success) {
      const error = reply.error ?? 'Pi rejected the prompt'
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
          if (!submission.requestId) {
            this.acknowledgements.push(submission)
          }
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
      this.reject(submission, error)
      return
    }
    this.releaseFrame(submission)
    if (reply.data?.disposition === 'handled' || reply.data?.agentInvoked === false) {
      if (this.deps.correlated) {
        this.completeLocal(submission)
      } else {
        this.accept(submission)
        this.deps.commandOnly()
        this.finishIfConsumed(submission)
      }
    }
  }

  private completeLocal(submission: Submission): void {
    this.accept(submission)
    this.deps.commandOnly()
    this.remove(submission)
  }

  private reject(submission: Submission, error: string): void {
    this.remove(submission)
    const fact = piRpcFailureFact(error, 'providerRejected')
    // Pi 0.84+ rejects sign-in before recording a prompt, proving it never reached the agent.
    this.deps.settled(
      submission.id,
      piPromptRejection(
        fact.kind === 'notSignedIn' && !submission.accepted
          ? { ...fact, neverReachedAgent: true as const }
          : fact
      )
    )
    if (submission.accepted) {
      this.deps.rejectedAfterAcceptance(fact)
    } else {
      this.deps.refused?.(submission.held)
    }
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
          piPromptRejection({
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
      this.releaseFrame(submission)
    }
    this.waiting.length = 0
    this.acknowledgements.length = 0
    this.pending.clear()
    this.correlated.clear()
  }

  private accept(submission: Submission): void {
    if (submission.accepted) {
      return
    }
    submission.accepted = true
    this.removeWaiting(submission)
    this.releaseFrame(submission)
    this.finishIfConsumed(submission)
    this.deps.accepted(submission.id, submission.at, submission.held)
  }
  private remove(submission: Submission): void {
    if (submission.requestId) {
      this.correlated.delete(submission.requestId)
    }
    for (const list of [this.waiting, this.acknowledgements]) {
      const index = list.indexOf(submission)
      if (index !== -1) {
        list.splice(index, 1)
      }
    }
    this.releaseFrame(submission)
    this.pending.delete(submission)
  }
  private removeWaiting(submission: Submission): void {
    const i = this.waiting.indexOf(submission)
    if (i !== -1) {
      this.waiting.splice(i, 1)
    }
  }
  private releaseFrame(submission: Submission): void {
    if (submission.frame) {
      this.heldBytes -= submission.bytes
      submission.frame = undefined
    }
  }
  private finishIfConsumed(submission: Submission): void {
    if (!this.waiting.includes(submission) && !this.acknowledgements.includes(submission)) {
      this.pending.delete(submission)
    }
  }
}

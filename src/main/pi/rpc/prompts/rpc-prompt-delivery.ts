import { liveInputNotDelivered } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import {
  agentSessionFailureFact,
  providerDiagnostic,
  type SubmissionRejectionFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionDispatchOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import type { JsonlRpcRecord } from '../../../jsonl-rpc/peer'
import { piRpcPromptReplySchema } from '../rpc-protocol'
import { PI_RPC_PEER_OPTIONS } from './rpc-prompt'

type Submission = {
  id: string
  at: number
  frame?: JsonlRpcRecord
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

const MISSING_KEY_PREFIX = 'No API key found for '
const OAUTH_REFRESH_PREFIX = 'OAuth refresh failed for '
const DEAD_OAUTH_GRANT = /invalid_grant|invalid_token|unauthorized_client|\brevoked\b/i
const TEMPORARY_OAUTH_FAILURE =
  /timeout|network|fetch failed|ECONN(?:REFUSED|RESET)|ETIMEDOUT|ETIMEOUT|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|FailedToOpenSocket|EAI_AGAIN|socket hang up|\b(?:408|425|429|5\d{2})\b|rate.?limit|too many requests|temporar|unavailable|forbidden|permission_denied|cloudflare|captcha/i

function hasExpiredRefreshToken(error: string): boolean {
  let refreshToken = false
  // Consume bounded tokens once rather than searching the remaining suffix at every token.
  for (const [part] of error.matchAll(/refresh[\s_]?token|expired|[\r\n\u2028\u2029]/gi)) {
    if (part.toLowerCase() === 'expired') {
      if (refreshToken) {
        return true
      }
    } else {
      refreshToken = part.length > 1
    }
  }
  return false
}

function piHttpErrorStatus(error: string): number | undefined {
  // Provider SDKs put status in the outer envelope; numbers in the body are not auth evidence.
  const status =
    /^([1-5]\d{2})(?:[ \t:]|$)/.exec(error)?.[1] ??
    /^[^\r\n:()]+ error \(([1-5]\d{2})\):/i.exec(error)?.[1] ??
    /^[^\r\n:()]+: ([1-5]\d{2}):/.exec(error)?.[1]
  return status === undefined ? undefined : Number(status)
}

/** A provider's HTTP 401 proves Pi sign-out only when Pi's /login saved that provider's credential. */
export function isPiProviderUnauthorized(error: string): boolean {
  return !error.startsWith(OAUTH_REFRESH_PREFIX) && piHttpErrorStatus(error) === 401
}

export function piRpcFailureFact<K extends 'providerRejected' | 'providerResponseFailed'>(
  error: string,
  fallback: K,
  externalCredential = false
) {
  const signInRequired =
    error.startsWith(MISSING_KEY_PREFIX) ||
    (error.startsWith('Authentication failed for ') && error.includes("Run '/login ")) ||
    (error.startsWith(OAUTH_REFRESH_PREFIX) &&
      (DEAD_OAUTH_GRANT.test(error) ||
        hasExpiredRefreshToken(error) ||
        (/\b401\b/.test(error) && !TEMPORARY_OAUTH_FAILURE.test(error)))) ||
    (!externalCredential && isPiProviderUnauthorized(error))
  return agentSessionFailureFact(signInRequired ? 'notSignedIn' : fallback, {
    detail: providerDiagnostic(error, signInRequired ? 'log' : 'person')
  })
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

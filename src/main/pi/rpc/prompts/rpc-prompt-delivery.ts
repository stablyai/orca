import {
  agentSessionFailureFact,
  providerDiagnostic,
  type SubmissionRejectionFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionDispatchOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { isJsonlRpcIdInScope, jsonlRpcSendId } from '../../../jsonl-rpc/peer-request-ids'
import type { JsonlRpcRecord } from '../../../jsonl-rpc/peer'
import { piRpcPromptReplySchema } from '../rpc-protocol'
import { PI_RPC_PEER_OPTIONS } from './rpc-prompt'

type Submission = {
  id: string
  at: number
  frame?: JsonlRpcRecord
  bytes: number
  accepted: boolean
  retries: number
  /** A kept agent's: the prompt's text, which its echo must repeat to be this send's. */
  text?: string
  /** Retain sign-in refusal until resubmission. */
  signInRefusal?: string
}
type DeliveryDeps = {
  send: (frame: JsonlRpcRecord) => Promise<void>
  accepted: (id: string, at: number) => void
  commandOnly: () => void
  rejectedAfterAcceptance: (fact: SubmissionRejectionFact) => void
  settled: (id: string, outcome: AgentSessionDispatchOutcome) => void
  failed: (error: Error) => void
  beforeWrite?: () => void
  refused?: () => void
  /** A kept agent's: this app's prompt id scope, since another app's replies may replay. */
  replyScope?: string
}

const MISSING_KEY_PREFIX = 'No API key found for '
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

export function piRpcFailureFact<K extends 'providerRejected' | 'providerResponseFailed'>(
  error: string,
  fallback: K
) {
  const signInRequired =
    error.startsWith(MISSING_KEY_PREFIX) ||
    (error.startsWith('Authentication failed for ') && error.includes("Run '/login ")) ||
    (error.startsWith('OAuth refresh failed for ')
      ? DEAD_OAUTH_GRANT.test(error) ||
        hasExpiredRefreshToken(error) ||
        (/\b401\b/.test(error) && !TEMPORARY_OAUTH_FAILURE.test(error))
      : piHttpErrorStatus(error) === 401)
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

/** The text of a user message Pi echoed, as its prompt frame spelled it. */
function echoText(content: string | readonly { type: string; text?: string }[] | undefined) {
  return typeof content === 'string' || content === undefined
    ? content
    : content
        .flatMap((block) => (block.type === 'text' && block.text ? [block.text] : []))
        .join('\n')
}

export class PiRpcPromptDelivery {
  private readonly acknowledgements: Submission[] = []
  private readonly waiting: Submission[] = []
  private readonly retries = new Set<ReturnType<typeof setTimeout>>()
  private readonly pending = new Set<Submission>()
  private heldBytes = 0
  private ended = false
  /** Pi echoed one of this app's ids: an idless reply is then never one of ours. */
  private echoes = false
  private sent = 0
  constructor(private readonly deps: DeliveryDeps) {}
  /** A kept agent's run takes its send from the echo of its prompt, not from its start. */
  get takesFromEcho(): boolean {
    return this.waiting[0]?.text !== undefined
  }
  get holdsDispatch(): boolean {
    return this.waiting.length > 0 || this.retries.size > 0
  }

  async submit(
    id: string,
    at: number,
    frame: JsonlRpcRecord,
    before?: () => Promise<void>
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
    const text =
      this.deps.replyScope !== undefined && typeof frame.message === 'string'
        ? { text: frame.message }
        : {}
    const submission: Submission = { id, at, frame, bytes, accepted: false, retries: 0, ...text }
    this.pending.add(submission)
    this.heldBytes += bytes
    try {
      await before?.()
      if (this.ended) {
        throw new Error('Pi ended before writing the prompt')
      }
      this.deps.beforeWrite?.()
      this.acknowledgements.push(submission)
      this.waiting.push(submission)
      await this.deps.send(this.identified(frame))
      return { state: 'admitted' }
    } catch {
      this.remove(submission)
      this.deps.refused?.()
      return { state: 'unknown', reason: 'Pi prompt write did not settle' }
    }
  }

  /** A kept agent may still hold an earlier app's prompts, so there a run or echo takes a send only
   *  when Pi echoes its text (`echo`); a `/` command, which Pi expands, is taken in order. */
  consumeNext(echo?: string | readonly { type: string; text?: string }[]): boolean {
    const submission = this.waiting[0]
    const text = submission?.text
    if (!submission || (text !== undefined && !text.startsWith('/') && echoText(echo) !== text)) {
      return false
    }
    this.accept(submission)
    return true
  }

  /** An earlier app's acknowledgement, replayed by the agent the daemon kept for this chat. */
  private foreign(frame: JsonlRpcRecord): boolean {
    const scope = this.deps.replyScope
    if (scope === undefined) {
      return false
    }
    if (frame.id !== undefined) {
      const owned = isJsonlRpcIdInScope(scope, frame.id)
      this.echoes ||= owned
      return !owned
    }
    return this.echoes || this.acknowledgements.length === 0
  }

  /** A kept agent's prompts carry this app's ids, so its replies are told from another app's. */
  private identified(frame: JsonlRpcRecord): JsonlRpcRecord {
    const scope = this.deps.replyScope
    return scope === undefined ? frame : { ...frame, id: jsonlRpcSendId(scope, ++this.sent) }
  }

  reply(frame: JsonlRpcRecord): void {
    if (this.foreign(frame)) {
      return
    }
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
          submission.signInRefusal = undefined
          this.acknowledgements.push(submission)
          this.waiting.push(submission)
          void this.deps
            .send(this.identified(frame))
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
        this.deps.refused?.()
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
    this.deps.accepted(submission.id, submission.at)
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

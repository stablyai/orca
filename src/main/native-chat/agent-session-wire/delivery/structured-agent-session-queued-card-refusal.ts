import type { AgentSessionRefusalDetailsByCode } from '../../../../shared/agent-session/failures/agent-session-refusal-details'
import {
  refuse,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  QueuedMessageAdmissionUnavailableError,
  QueuedMessageNotConsumableError,
  QueuedMessageNotOwedError
} from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import { BotFailureError } from '../../../../shared/bots/core/bot-failure-copy'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'

/** A steer ahead of a Send broke, not refused, after others went: the Send answers that they went,
 *  and its pressed card stays queued behind the broken one. */
export class QueuedSteersAheadBrokenError extends Error {
  constructor(
    readonly handedOver: number,
    cause: unknown
  ) {
    super(`a steer ahead of a Send failed after ${handedOver} went`, { cause })
    this.name = 'QueuedSteersAheadBrokenError'
  }
}

/** Whether a Send's hand-off of its pressed card was refused rather than broken: it changed, its
 *  mail is no longer owed or can't be confirmed, or its guard turned it down. */
export function isQueuedCardRefusal(error: unknown): boolean {
  return (
    error instanceof QueuedMessageNotConsumableError ||
    error instanceof QueuedMessageNotOwedError ||
    error instanceof BotFailureError ||
    error instanceof QueuedMessageAdmissionUnavailableError
  )
}

type EarlierQueuedMessagesSentDetails =
  AgentSessionRefusalDetailsByCode['agent_session_operation_invalid']

/** What refused the pressed card, in the fields its notice reads; none when it broke. */
function refusedCardDetails(error: unknown): Omit<EarlierQueuedMessagesSentDetails, 'reason'> {
  if (error instanceof BotFailureError) {
    return { botFailure: error.data.botFailure }
  }
  if (error instanceof QueuedMessageNotConsumableError) {
    return { queuedCardRefusal: 'queuedCardChanged' }
  }
  if (error instanceof QueuedMessageAdmissionUnavailableError) {
    return { queuedCardRefusal: 'verificationUnavailable' }
  }
  if (error instanceof QueuedMessageNotOwedError) {
    return {
      queuedCardRefusal: error.owed === 'stale' ? 'continuationSuperseded' : 'mailOwnerUnconfirmed'
    }
  }
  return {}
}

/** The pressed card was refused after steers ahead of it were handed over: that some of them went,
 *  and why this one did not. An older client, which does not know the reason, falls back to the
 *  code's words: that the message was not sent. */
export function earlierQueuedMessagesSentRefusal(refusal?: unknown): AgentSessionWireRefusal {
  return refuse(
    'agent_session_operation_invalid',
    { reason: 'earlierQueuedMessagesSent', ...refusedCardDetails(refusal) },
    'Some earlier queued messages were sent ahead of this Send, but this message was not.'
  )
}

/** Whether a hand-off's submission was written, read back by its id when its write threw: a write
 *  can throw after it committed. `unreadable`: what a read that fails counts as. */
export async function queuedHandOverWritten(
  ctx: Pick<AgentSessionTurnContext, 'journal'>,
  submissionId: string,
  unreadable: boolean
): Promise<boolean> {
  return Promise.resolve()
    .then(() => ctx.journal.reads.submission(submissionId))
    .then(
      (found) => found !== undefined,
      () => unreadable
    )
}

/** A Send's answer when the hand-off of its pressed card threw: the refusal the person is shown, or
 *  undefined when the throw was no refusal and the Send rethrows it. `submissionId`: the pressed
 *  card's own hand-off, read to tell whether it was written before what broke. */
export async function queuedCardRefusalAnswer(
  context: StructuredAgentSessionMutationContext,
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'journal'>,
  messageId: string,
  submissionId: string,
  error: unknown,
  sentAhead: number
): Promise<{ ok: false; refusal: AgentSessionWireRefusal } | undefined> {
  // Logged where it broke; the pressed card was never handed over, so nothing names why.
  if (error instanceof QueuedSteersAheadBrokenError) {
    return { ok: false, refusal: earlierQueuedMessagesSentRefusal() }
  }
  const logBroken = (broken: unknown) =>
    context.deps.logger.warn('a Send broke after the steers ahead of it went', {
      scope: 'queued-send',
      sessionId: ctx.sessionId,
      error: broken
    })
  // Broken, not refused, after steers went: they went, and this one did not unless its hand-off was
  // written. Written, or unknown, the Send rethrows rather than say it was not sent.
  if (sentAhead > 0 && !isQueuedCardRefusal(error)) {
    const written = await queuedHandOverWritten(ctx, submissionId, true)
    if (written) {
      return undefined
    }
    logBroken(error)
    return { ok: false, refusal: earlierQueuedMessagesSentRefusal() }
  }
  // Steers handed over ahead of it already reached the agent, so whatever refused the pressed
  // card, the notice says they went, this one did not, and why.
  const refusedAfterSteers =
    sentAhead > 0 && isQueuedCardRefusal(error)
      ? { ok: false as const, refusal: earlierQueuedMessagesSentRefusal(error) }
      : undefined
  if (error instanceof QueuedMessageNotConsumableError) {
    return (
      refusedAfterSteers ?? {
        ok: false,
        refusal: {
          code: 'agent_session_operation_invalid',
          message: 'The queued message changed underneath this Send; try again.'
        }
      }
    )
  }
  // Typed reasons, so desktop and phone say what happened: one notice, never this prose.
  if (error instanceof QueuedMessageNotOwedError) {
    if (error.owed === 'unavailable') {
      return (
        refusedAfterSteers ?? {
          ok: false,
          // Not only after a restart, so never the restart's words: refused before admission, so
          // the same Send can be pressed again once the mailbox answers.
          refusal: refuse(
            'execution_owner_reconciling',
            { reason: 'mailOwnerUnconfirmed' },
            "Orca can't confirm this queued mail is still owed to this chat."
          )
        }
      )
    }
    try {
      await ctx.journal.queuedMessages.withdraw([messageId], undefined, true)
    } catch (withdrawError) {
      // The steers ahead went, so the Send says so; the card was not removed, so not why.
      if (!refusedAfterSteers) {
        throw withdrawError
      }
      logBroken(withdrawError)
      return { ok: false, refusal: earlierQueuedMessagesSentRefusal() }
    }
    return (
      refusedAfterSteers ?? {
        ok: false,
        refusal: refuse(
          'agent_session_operation_invalid',
          { reason: 'continuationSuperseded' },
          'This message no longer applies to this chat, so it was removed.'
        )
      }
    )
  }
  return refusedAfterSteers
}

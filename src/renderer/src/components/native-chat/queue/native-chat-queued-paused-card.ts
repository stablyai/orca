import { agentSessionFailureDetailText } from '../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import { readAgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { selectionPauseWayOut } from '../../../../../shared/agent-session/failures/structured-agent-session-rejection-words'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { agentSessionWriteNoticeText } from '../messages/notices/agent-session-write-notice-text'

/** The folded header keeps a paused card's reason only where it fits beside the state, its way out
 *  and the queue's buttons; elsewhere it is for screen readers and the alert's tooltip. */
export const QUEUED_PAUSED_HEADER_REASON = '@max-[880px]:sr-only'
/** A paused card's caption sits beside its text on a wide dock, and under the row on a narrow one,
 *  where the row's controls would leave it a sliver. */
export const QUEUED_PAUSED_CAPTION_WIDE = '@max-[400px]:hidden'
export const QUEUED_PAUSED_CAPTION_NARROW = 'hidden @max-[400px]:block'
/** Under the row, lined up with the card's text past its icon. */
export const QUEUED_PAUSED_ROW_INDENT = 'pl-[calc(var(--spacing)*4.5)]'

/** What sends a card paused after the agent's sign-in changed. Null for any other card. */
export function queuedMessagePausedAction(
  card: Pick<QueuedMessageCard, 'hold' | 'returnedRejection'>
): string | null {
  const fact = card.hold === 'returned' ? readAgentSessionFailureFact(card.returnedRejection) : null
  const wayOut = selectionPauseWayOut(fact)
  return wayOut ? agentSessionWriteNoticeText([wayOut]) : null
}

/** The agent's own words for a paused card, behind its Details. */
export function queuedMessagePausedDetail(
  card: Pick<QueuedMessageCard, 'hold' | 'returnedRejection'>
): string | undefined {
  const fact = card.hold === 'returned' ? readAgentSessionFailureFact(card.returnedRejection) : null
  return fact?.kind === 'selectionUnavailableAfterSignInChange'
    ? agentSessionFailureDetailText(fact)
    : undefined
}

/**
 * How a returned card says why it came back. A paused card's caption is its reason, then its way
 * out, wrapping (narrow docks keep the way out alone), and it is the one caption that never gives
 * way to Retry on a narrow dock. Retry's tooltip gives the reason, then the way out.
 */
export function queuedMessagePausedPresentation(input: {
  reason: string | null
  pausedAction: string | null
  retries: boolean
  waitsForAgent: boolean
}): { captionYieldsWhenNarrow: boolean; retryHint: string | null } {
  const { reason, pausedAction } = input
  return {
    captionYieldsWhenNarrow: input.retries && !input.waitsForAgent && pausedAction === null,
    retryHint: reason && pausedAction ? `${reason} ${pausedAction}` : reason
  }
}

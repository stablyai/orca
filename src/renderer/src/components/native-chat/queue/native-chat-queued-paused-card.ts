import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { readAgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'

/** A card paused after the agent's sign-in changed leads with what sends it. Null for any other card. */
export function queuedMessagePausedAction(
  card: Pick<QueuedMessageCard, 'hold' | 'returnedRejection'>,
  t: Translate = translate
): string | null {
  const fact = card.hold === 'returned' ? readAgentSessionFailureFact(card.returnedRejection) : null
  if (fact?.kind !== 'selectionUnavailableAfterSignInChange') {
    return null
  }
  return fact.selection?.which === 'effort'
    ? t('components.native-chat.queuedMessages.pickEffortToSend', 'Pick another effort to send.')
    : t('components.native-chat.queuedMessages.pickModelToSend', 'Pick another model to send.')
}

/**
 * How a returned card shows why it came back. On a narrow dock with a mouse a retryable caption gives
 * way to Retry, except a paused card's, which is the only visible way out and wraps rather than
 * truncating. Retry's tooltip gives the reason, then a paused card's way out; an expanded paused card
 * shows its reason for touch.
 */
export function queuedMessagePausedPresentation(input: {
  reason: string | null
  pausedAction: string | null
  retries: boolean
  waitsForAgent: boolean
}): {
  captionYieldsWhenNarrow: boolean
  captionWraps: boolean
  retryHint: string | null
  expandedReason: string | null
} {
  const { reason, pausedAction } = input
  return {
    captionYieldsWhenNarrow: input.retries && !input.waitsForAgent && pausedAction === null,
    captionWraps: pausedAction !== null,
    retryHint: reason && pausedAction ? `${reason} ${pausedAction}` : reason,
    expandedReason: pausedAction ? reason : null
  }
}

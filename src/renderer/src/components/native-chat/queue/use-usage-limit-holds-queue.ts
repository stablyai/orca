import { useMemo } from 'react'
import { useNativeChatOrcaStopView } from '../messages/notices/native-chat-orca-stop-context'
import type { QueuedMessageCard } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import { useUsageLimitContinueClock } from '../usage/use-usage-limit-continue-clock'
import type { StructuredAgentSessionQueuedMessagesController } from './use-structured-agent-session-queued-messages'

/** A usage limit's known reset is ahead, so the host refuses Send, Send all and Resume. */
export function useUsageLimitHoldsQueue(): boolean {
  const { queueUsageLimitContinueAt, usageLimitClockOffsetMs } = useNativeChatOrcaStopView()
  const passed = useUsageLimitContinueClock(queueUsageLimitContinueAt, usageLimitClockOffsetMs)
  return queueUsageLimitContinueAt !== undefined && !passed
}

/** The limit holds only what would go to the limited agent; a card for another agent still goes.
 *  A returned card's Retry follows the agent picked since, so its caller passes `retrySwitches`. */
export const usageLimitHoldsCard = (
  limitHeld: boolean,
  card: Pick<QueuedMessageCard, 'state' | 'targetsOtherAgent' | 'command'> | undefined,
  retrySwitches?: boolean
): boolean => {
  const picked = card?.state === 'returned' ? retrySwitches : undefined
  return limitHeld && (!(picked ?? card?.targetsOtherAgent) || card?.command === true)
}

/** What the bar says the queue waits for while the limit card shows. The host already drops the
 *  limit's own pause, so a published one is a person's Stop or another failure and keeps its label. */
export function useQueueLimitLabel(
  limitHeld: boolean,
  { cards, held = cards, pause }: StructuredAgentSessionQueuedMessagesController
): 'autoResumes' | 'waits' | 'ready' | null {
  const { usageLimitCut, usageLimitAutoContinue } = useNativeChatOrcaStopView()
  const shown = !!usageLimitCut && pause === null && cards.length > 0
  const waits = shown && limitHeld
  // Waiting agent mail counts too: it holds the cards behind it.
  const next = useMemo(
    () => (waits ? held.find((card) => card.resumeEligible) : undefined),
    [waits, held]
  )
  if (!shown) {
    return null
  }
  // Returned and held cards wait for the person, not the limit.
  if (!next || !usageLimitHoldsCard(limitHeld, next)) {
    return 'ready'
  }
  return usageLimitAutoContinue?.kind === 'scheduled' ? 'autoResumes' : 'waits'
}

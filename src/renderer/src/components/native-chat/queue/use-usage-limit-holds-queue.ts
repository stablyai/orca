import { useNativeChatOrcaStopView } from '../messages/notices/native-chat-orca-stop-context'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { useUsageLimitContinueClock } from '../usage/use-usage-limit-continue-clock'

/** A usage limit's known reset is ahead, so the host refuses Send, Send all and Resume. */
export function useUsageLimitHoldsQueue(): boolean {
  const { usageLimitContinueAt } = useNativeChatOrcaStopView()
  const passed = useUsageLimitContinueClock(usageLimitContinueAt)
  return usageLimitContinueAt !== undefined && !passed
}

/** The limit holds only what would go to the limited agent; a card for another agent still goes. */
export const usageLimitHoldsCard = (
  limitHeld: boolean,
  card: Pick<QueuedMessageCard, 'targetsOtherAgent' | 'command'> | undefined
): boolean => limitHeld && (!card?.targetsOtherAgent || card.command === true)

import { useNativeChatOrcaStopView } from '../messages/notices/native-chat-orca-stop-context'
import { useUsageLimitContinueClock } from '../usage/use-usage-limit-continue-clock'

/** A usage limit's known reset is ahead, so the host refuses Send, Send all and Resume. */
export function useUsageLimitHoldsQueue(): boolean {
  const { usageLimitContinueAt } = useNativeChatOrcaStopView()
  const passed = useUsageLimitContinueClock(usageLimitContinueAt)
  return usageLimitContinueAt !== undefined && !passed
}

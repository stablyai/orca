import { validResetAt } from '@/components/status-bar/usage/usage-reset-caption'
import type { NativeChatUsageLimitCut } from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { useUsageLimitContinueClock } from './use-usage-limit-continue-clock'

/** The chat's usage-limit transitions, kept once for the whole pane. `continueReady`: the card's
 *  manual Continue applies (its reset, or earlier after an account switch). `sendHeld`: the host
 *  still holds the cut (its time, a later same-account reading included, is known and ahead), so
 *  queued and waiting-mail Send and the head steer would fail at once. A missing time proves neither
 *  a hold nor room, so an unknown reset holds nothing, as on the host. One clock serves both unless
 *  their deadlines differ. */
export function useNativeChatUsageLimitTransitions(
  cut: NativeChatUsageLimitCut | null | undefined,
  continueAt: number | undefined,
  holdUntil: number | undefined
): { continueReady: boolean; sendHeld: boolean } {
  const { manualAt, holdAt } = usageLimitTransitionDeadlines(cut, continueAt, holdUntil)
  const continueReady = useUsageLimitContinueClock(manualAt)
  const holdPassed = useUsageLimitContinueClock(holdAt === manualAt ? undefined : holdAt)
  const sendHeld = holdAt !== undefined && !(holdAt === manualAt ? continueReady : holdPassed)
  return { continueReady, sendHeld }
}

/** The two deadlines: manual Continue's, and the host's hold, which a same-account reading still
 *  spent can push past the reset. Undefined when the cut names no time. */
export function usageLimitTransitionDeadlines(
  cut: NativeChatUsageLimitCut | null | undefined,
  continueAt: number | undefined,
  holdUntil: number | undefined
): { manualAt: number | undefined; holdAt: number | undefined } {
  if (!cut) {
    return { manualAt: undefined, holdAt: undefined }
  }
  return {
    manualAt: validResetAt(continueAt ?? cut.resetsAt) ?? undefined,
    holdAt: validResetAt(holdUntil ?? cut.resetsAt) ?? undefined
  }
}

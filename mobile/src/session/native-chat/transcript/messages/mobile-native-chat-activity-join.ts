import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatActivityJoin } from '../../../../../../src/shared/native-chat/transcript/events/native-chat-activity-rows'
import { spacing } from '../../../../theme/mobile-theme'

/** Text to text: 4 pt between rows that each pad 4, a 32 pt pitch. */
export const MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP = spacing.md

/** Pulls a row into its own vertical padding on its touching sides, leaving half the gap there. An
 *  item note row pads `xs`; every other one-line row sits in a message row's `sm`. */
export function mobileNativeChatActivityJoinMargins(
  join: NativeChatActivityJoin | undefined,
  message: NativeChatMessage
): { marginTop?: number; marginBottom?: number } {
  const pull =
    MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP / 2 - (message.botItemNote ? spacing.xs : spacing.sm)
  return {
    ...(join === 'above' || join === 'both' ? { marginTop: pull } : {}),
    ...(join === 'below' || join === 'both' ? { marginBottom: pull } : {})
  }
}

import {
  normalizeNativeChatPickerUses,
  type NativeChatPickerUse
} from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-uses'
import { MAX_NATIVE_CHAT_PICKER_MOST_USED } from '../../../../../../src/shared/native-chat/settings/native-chat-appearance-settings'

/** The paired computer's Top section: how many rows it shows and what ranks them. */
export type MobileNativeChatMostUsedReply = { limit: number; uses: NativeChatPickerUse[] }

/** Null leaves the menu as it is: Top is off there, or the reply is not one this phone reads. */
export function readMobileNativeChatMostUsedReply(
  raw: unknown
): MobileNativeChatMostUsedReply | null {
  if (typeof raw !== 'object' || raw === null || !('limit' in raw) || !('uses' in raw)) {
    return null
  }
  const { limit, uses } = raw
  return typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0
    ? {
        limit: Math.min(limit, MAX_NATIVE_CHAT_PICKER_MOST_USED),
        uses: normalizeNativeChatPickerUses(uses)
      }
    : null
}

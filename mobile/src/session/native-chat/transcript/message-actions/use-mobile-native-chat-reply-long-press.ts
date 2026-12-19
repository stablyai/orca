import { useCallback, useContext, useEffect } from 'react'
import { Platform } from 'react-native'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'
import { replyLongPressSelectsText } from './mobile-native-chat-reply-selection'

/** The row's long press: undefined where it selects the reply's text in place, whose actions sheet
 *  the selection's ⋯ then opens through `openSheet`. */
export function useMobileNativeChatReplyLongPress({
  message,
  fromAgent,
  prose,
  openSheet
}: {
  message: NativeChatMessage
  fromAgent: boolean
  prose: readonly NativeChatBlock[]
  /** Opens this row's actions sheet; stable, so the row's memoized Markdown keeps its context. */
  openSheet: (via: 'longPress' | 'press') => void
}): (() => void) | undefined {
  const { replyActions } = useContext(MobileNativeChatRowOverlaysContext)
  const selectsText = replyLongPressSelectsText({
    platform: Platform.OS,
    role: message.role,
    fromAgent,
    prose
  })
  const longPress = useCallback(() => openSheet('longPress'), [openSheet])
  useEffect(
    () => (selectsText ? replyActions?.register(message.id, () => openSheet('press')) : undefined),
    [selectsText, replyActions, message.id, openSheet]
  )
  return selectsText ? undefined : longPress
}

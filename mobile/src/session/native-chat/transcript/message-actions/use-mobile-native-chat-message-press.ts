import { useCallback, useContext, useLayoutEffect, useRef } from 'react'
import {
  isTextBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { withoutNativeChatVisualDirectiveLines } from '../../../../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import {
  MobileNativeChatRepliesSelectContext,
  MobileNativeChatRowOverlaysContext
} from './mobile-native-chat-row-overlays'

/** What a long press on a message does: it opens the message's actions, except on the words of an agent's
 *  own reply (`replyProse`), which it selects while the composer's Quote tab can take them. */
export function useMobileNativeChatMessagePress(
  message: NativeChatMessage,
  rewindable: true | undefined,
  replyProse: readonly NativeChatBlock[] | null
): { onLongPress: () => void; selectsText: boolean } {
  const { openActions, registerReply } = useContext(MobileNativeChatRowOverlaysContext)
  const repliesSelect = useContext(MobileNativeChatRepliesSelectContext)
  // A ref keeps the memoized Markdown context stable as the message streams.
  const pressed = useRef(message)
  useLayoutEffect(() => {
    pressed.current = message
  }, [message])
  const onLongPress = useCallback(
    () => openActions(pressed.current, 'longPress', rewindable ? { rewindable } : undefined),
    [openActions, rewindable]
  )
  const selectsText =
    repliesSelect &&
    replyProse !== null &&
    // A visual or card line draws no words to select.
    replyProse.some(
      (block) =>
        isTextBlock(block) && withoutNativeChatVisualDirectiveLines(block.text).trim() !== ''
    )
  useLayoutEffect(
    () =>
      selectsText
        ? registerReply?.(message.id, () => openActions(pressed.current, 'press'))
        : undefined,
    [selectsText, registerReply, message.id, openActions]
  )
  return { onLongPress, selectsText }
}

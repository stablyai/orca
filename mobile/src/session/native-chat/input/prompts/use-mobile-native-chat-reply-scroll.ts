import { useRef } from 'react'
import type { LayoutChangeEvent, ScrollViewInstance } from 'react-native'
import type { MobileTextInputHandle } from '../../../../platform/text-input/text-input-handle'

// Dictation can start with the keyboard closed and expand the inline mic into a status row.
export function useMobileNativeChatReplyScroll(dictatingHere: boolean) {
  const scrollRef = useRef<ScrollViewInstance>(null)
  const inputRef = useRef<MobileTextInputHandle>(null)
  const viewportHeight = useRef(0)
  const replyTop = useRef(0)
  const revealReply = (): void => {
    if (dictatingHere) {
      scrollRef.current?.scrollToEnd({ animated: false })
    } else if (inputRef.current?.isFocused()) {
      scrollRef.current?.scrollTo({ y: replyTop.current, animated: false })
    }
  }
  // Only shrinking can hide the reply; a step change that grows the card keeps its reset to the question.
  const onViewportLayout = (event: LayoutChangeEvent): void => {
    const { height } = event.nativeEvent.layout
    const shrank = height < viewportHeight.current
    viewportHeight.current = height
    if (shrank) {
      revealReply()
    }
  }
  const onReplyLayout = (event: LayoutChangeEvent): void => {
    replyTop.current = event.nativeEvent.layout.y
    revealReply()
  }
  return {
    scrollRef,
    inputRef,
    revealReply,
    onReplyLayout,
    scrollProps: {
      ref: scrollRef,
      onLayout: onViewportLayout,
      // React Native Web observes the content only if it has a layout handler at mount.
      onContentSizeChange: () => {
        if (dictatingHere) {
          revealReply()
        }
      }
    }
  }
}

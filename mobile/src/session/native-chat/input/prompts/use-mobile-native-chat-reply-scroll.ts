import { useRef } from 'react'
import type { LayoutChangeEvent, ScrollViewInstance } from 'react-native'
import type { MobileTextInputHandle } from '../../../../platform/text-input/text-input-handle'

// Keep a focused reply in view when its card shrinks above the keyboard.
export function useMobileNativeChatReplyScroll() {
  const scrollRef = useRef<ScrollViewInstance>(null)
  const inputRef = useRef<MobileTextInputHandle>(null)
  const viewportHeight = useRef(0)
  const replyTop = useRef(0)
  const revealReply = (): void => {
    if (inputRef.current?.isFocused()) {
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
  return { scrollRef, inputRef, revealReply, onViewportLayout, onReplyLayout }
}

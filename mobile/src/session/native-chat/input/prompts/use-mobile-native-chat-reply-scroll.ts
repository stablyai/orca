import { useRef, useState } from 'react'
import type { LayoutChangeEvent, ScrollViewInstance } from 'react-native'
import type { MobileTextInputHandle } from '../../../../platform/text-input/text-input-handle'

// Of the card's height, the most a long question may hold while its reply is typed: its end stays.
const QUESTION_SHARE = 0.4
// Over the keyboard of a phone on its side, the reply's own lines need all there is.
const REPLY_ONLY_BELOW = 100

// Dictation can start with the keyboard closed and expand the inline mic into a status row.
export function useMobileNativeChatReplyScroll(dictatingHere: boolean) {
  const scrollRef = useRef<ScrollViewInstance>(null)
  const inputRef = useRef<MobileTextInputHandle>(null)
  const viewportHeight = useRef(0)
  const [heights, setHeights] = useState({ viewport: 0, question: 0 })
  const questionShare = heights.viewport < REPLY_ONLY_BELOW ? 0 : QUESTION_SHARE
  const revealReply = (): void => {
    if (dictatingHere || inputRef.current?.isFocused()) {
      scrollRef.current?.scrollToEnd({ animated: false })
    }
  }
  // Only shrinking can hide the reply; a step change that grows the card keeps its reset to the question.
  const onViewportLayout = (event: LayoutChangeEvent): void => {
    const { height } = event.nativeEvent.layout
    const shrank = height < viewportHeight.current
    viewportHeight.current = height
    setHeights((now) => (now.viewport === height ? now : { ...now, viewport: height }))
    if (shrank) {
      revealReply()
    }
  }
  return {
    scrollRef,
    inputRef,
    revealReply,
    scrollProps: {
      ref: scrollRef,
      onLayout: onViewportLayout,
      // The reply opening, or growing by a line, stays in view. React Native Web observes the content
      // only if it has a layout handler at mount.
      onContentSizeChange: revealReply
    },
    /** The question stays at the top of the card over the options scrolling under it. */
    questionPin: {
      top: Math.min(0, Math.round(heights.viewport * questionShare) - heights.question),
      onLayout: (event: LayoutChangeEvent): void => {
        const { height } = event.nativeEvent.layout
        setHeights((now) => (now.question === height ? now : { ...now, question: height }))
      }
    }
  }
}

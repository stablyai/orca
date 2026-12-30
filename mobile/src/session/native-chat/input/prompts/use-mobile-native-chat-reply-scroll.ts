import { useRef, useState } from 'react'
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollViewInstance
} from 'react-native'
import type { MobileTextInputHandle } from '../../../../platform/text-input/text-input-handle'
import { ASK_CARD_PADDING } from './MobileNativeChatAsk.styles'

// Dictation can start with the keyboard closed and expand the inline mic into a status row.
export function useMobileNativeChatReplyScroll(dictatingHere: boolean) {
  const scrollRef = useRef<ScrollViewInstance>(null)
  const inputRef = useRef<MobileTextInputHandle>(null)
  const metrics = useRef({ offset: 0, viewport: 0, content: 0 })
  const [moreBelow, setMoreBelow] = useState(false)
  const measure = (next: Partial<typeof metrics.current>): void => {
    const { offset, viewport, content } = Object.assign(metrics.current, next)
    // The end padding alone is nothing to scroll to.
    setMoreBelow(viewport > 0 && content - offset - viewport > ASK_CARD_PADDING)
  }
  const revealReply = (): void => {
    if (dictatingHere || inputRef.current?.isFocused()) {
      scrollRef.current?.scrollToEnd({ animated: false })
    }
  }
  // Only shrinking can hide the reply; a step change that grows the card keeps its reset to the question.
  const onViewportLayout = (event: LayoutChangeEvent): void => {
    const { height } = event.nativeEvent.layout
    const shrank = height < metrics.current.viewport
    measure({ viewport: height })
    if (shrank) {
      revealReply()
    }
  }
  return {
    scrollRef,
    inputRef,
    revealReply,
    moreBelow,
    scrollProps: {
      ref: scrollRef,
      onLayout: onViewportLayout,
      scrollEventThrottle: 32,
      onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) =>
        measure({ offset: event.nativeEvent.contentOffset.y }),
      // React Native Web observes the content only if it has a layout handler at mount.
      onContentSizeChange: (_width: number, height: number) => {
        measure({ content: height })
        if (dictatingHere) {
          revealReply()
        }
      }
    }
  }
}

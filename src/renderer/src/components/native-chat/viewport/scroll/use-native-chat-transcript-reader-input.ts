import { useCallback, type RefObject } from 'react'
import type { useNativeChatNavigation } from '../navigation/use-native-chat-transcript-navigation'
import type { useNativeChatTranscriptWindow } from '../virtualization/use-native-chat-transcript-window'
import { useNativeChatReaderScrollInput } from './native-chat-reader-scroll-input'
import type { useNativeChatTranscriptScroll } from './use-native-chat-transcript-scroll'

/** The reader's own scrolling, told to everything that would otherwise move the transcript. */
export function useNativeChatTranscriptReaderInput({
  scrollRef,
  navigation,
  transcriptScroll,
  transcriptWindow
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  navigation: ReturnType<typeof useNativeChatNavigation>
  transcriptScroll: ReturnType<typeof useNativeChatTranscriptScroll>
  transcriptWindow: ReturnType<typeof useNativeChatTranscriptWindow>
}): ReturnType<typeof useNativeChatReaderScrollInput> {
  const onReaderScroll = useCallback(() => {
    navigation.beginNavigation()
    transcriptScroll.recordReaderScroll()
  }, [navigation, transcriptScroll])
  return useNativeChatReaderScrollInput(scrollRef, {
    onReaderScroll,
    onTakeScroll: transcriptWindow.cancelAlign,
    onReaderAct: transcriptWindow.releaseEndPin,
    onLeaveEnd: transcriptScroll.readerLeavesEnd,
    onScrollGesture: transcriptScroll.forwardedGesture
  })
}

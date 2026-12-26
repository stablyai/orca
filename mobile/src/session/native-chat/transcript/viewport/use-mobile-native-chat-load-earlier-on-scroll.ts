import { useCallback } from 'react'
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import type { OlderPagePhase } from '../ingestion/use-mobile-older-page-loader'
import type { MobileNativeChatTailFollow } from './use-mobile-native-chat-tail-follow'

// Own module keeps MobileNativeChatView under max-lines.
export function useMobileNativeChatLoadEarlierOnScroll(
  {
    hasMore,
    olderPages = 'idle',
    onLoadEarlier
  }: {
    hasMore?: boolean
    olderPages?: OlderPagePhase
    onLoadEarlier?: () => void
  },
  {
    recordScrollMetrics,
    scrollMayLoadEarlier
  }: Pick<MobileNativeChatTailFollow, 'recordScrollMetrics' | 'scrollMayLoadEarlier'>
) {
  const loadEarlier = useCallback(() => onLoadEarlier?.(), [onLoadEarlier])
  const loadEarlierNearTop = hasMore && olderPages === 'idle' ? loadEarlier : undefined
  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset } = e.nativeEvent
      recordScrollMetrics(e.nativeEvent)
      if (contentOffset.y < 60 && scrollMayLoadEarlier()) {
        loadEarlierNearTop?.()
      }
    },
    [loadEarlierNearTop, scrollMayLoadEarlier, recordScrollMetrics]
  )
  return { loadEarlier, loadEarlierNearTop, onScroll }
}

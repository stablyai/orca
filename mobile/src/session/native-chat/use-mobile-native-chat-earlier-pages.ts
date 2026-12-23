import { useCallback } from 'react'
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native'

/** Loads earlier history when the reader scrolls near the top. */
export function useMobileNativeChatEarlierPages(
  {
    recordScrollMetrics,
    scrollMayLoadEarlier
  }: {
    recordScrollMetrics: (event: NativeScrollEvent) => void
    scrollMayLoadEarlier: () => boolean
  },
  {
    hasMore,
    olderPages,
    onLoadEarlier
  }: {
    hasMore: boolean | undefined
    olderPages: string
    onLoadEarlier: (() => void) | undefined
  }
) {
  const loadEarlier = useCallback(() => onLoadEarlier?.(), [onLoadEarlier])
  const loadEarlierNearTop = hasMore && olderPages === 'idle' ? loadEarlier : undefined
  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      recordScrollMetrics(e.nativeEvent)
      if (e.nativeEvent.contentOffset.y < 60 && scrollMayLoadEarlier()) {
        loadEarlierNearTop?.()
      }
    },
    [loadEarlierNearTop, scrollMayLoadEarlier, recordScrollMetrics]
  )
  return { loadEarlier, loadEarlierNearTop, onScroll }
}

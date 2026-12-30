import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollViewInstance } from 'react-native'

/**
 * For one scroll view that several tabs fill in turn: each opens where it was left. `shows` names
 * what narrows the open tab, so one that changed meanwhile starts at its top.
 */
export function useTabPlaces(
  list: RefObject<ScrollViewInstance | null>,
  tab: string,
  shows: string
) {
  const places = useRef(new Map<string, { shows: string; y: number }>())
  const open = useRef({ tab, shows })
  useLayoutEffect(() => {
    const switched = open.current.tab !== tab
    open.current = { tab, shows }
    if (switched) {
      const place = places.current.get(tab)
      list.current?.scrollTo({ y: place?.shows === shows ? place.y : 0, animated: false })
    }
  }, [list, shows, tab])
  return {
    scrollEventThrottle: 100,
    onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { tab: openTab, shows: openShows } = open.current
      places.current.set(openTab, { shows: openShows, y: nativeEvent.contentOffset.y })
    }
  }
}

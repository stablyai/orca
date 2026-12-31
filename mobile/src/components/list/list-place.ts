import type { SectionList } from 'react-native'

/** What a FlatList, SectionList and ScrollView share. */
export type ScrollableList = Pick<SectionList, 'getScrollResponder'>

export type ListPlace = { y: number }

export function readListPlace(list: ScrollableList): ListPlace {
  return { y: list.getScrollResponder()?.getNativeScrollRef()?.scrollTop ?? 0 }
}

/** Shows the list at `place` with no motion. */
export function showListPlace(list: ScrollableList, { y }: ListPlace): void {
  list.getScrollResponder()?.scrollTo({ y, animated: false })
}

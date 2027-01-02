import type { SectionList } from 'react-native'

/** What a FlatList, SectionList and ScrollView share. */
export type ScrollableList = Pick<SectionList, 'getScrollResponder'>

/** Where rows are in a virtualized list, by key. */
export type RowFrames = Readonly<Record<string, { offset: number; length: number; index: number }>>

export type ListPlace = { y: number; frames?: RowFrames }

export function readListPlace(list: ScrollableList): ListPlace {
  return { y: list.getScrollResponder()?.getNativeScrollRef()?.scrollTop ?? 0 }
}

/** Shows the list at `place` with no motion. */
export function showListPlace(list: ScrollableList, { y }: ListPlace): void {
  list.getScrollResponder()?.scrollTo({ y, animated: false })
}

import type { SectionList } from 'react-native'

/** What a FlatList, SectionList and ScrollView share. */
type ScrollableList = Pick<SectionList, 'getScrollResponder'>

/** For a second tap on the open tab. */
export function scrollListToTop(list: ScrollableList | null): void {
  list?.getScrollResponder()?.scrollTo({ y: 0, animated: true })
}

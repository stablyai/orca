import type { SectionList } from 'react-native'
import { readReduceMotion } from '../../platform/accessibility/use-reduced-motion'

/** What a FlatList, SectionList and ScrollView share. */
export type ScrollableList = Pick<SectionList, 'getScrollResponder'>

/** For a second tap on the open tab. */
export function scrollListToTop(list: ScrollableList | null): void {
  list?.getScrollResponder()?.scrollTo({ y: 0, animated: !readReduceMotion() })
}

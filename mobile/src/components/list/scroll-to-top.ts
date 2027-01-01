import { readReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import type { ScrollableList } from './list-place'

/** For a second tap on the open tab. */
export function scrollListToTop(list: ScrollableList | null): void {
  list?.getScrollResponder()?.scrollTo({ y: 0, animated: !readReduceMotion() })
}

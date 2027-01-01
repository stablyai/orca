import type { RefObject } from 'react'
import type { ScrollViewInstance } from 'react-native'

/** Page only (sheet-top-fade.web.ts): React Native has no mask to fade a scroller with. */
export function useSheetTopFade(
  _scrollRef: RefObject<ScrollViewInstance | null>,
  _enabled: boolean
): void {}

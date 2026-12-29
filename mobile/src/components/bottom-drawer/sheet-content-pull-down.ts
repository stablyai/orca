import type { RefObject } from 'react'
import type { ScrollViewInstance } from 'react-native'

// Native scrollers already share a pull-down at their top with the sheet's drag.
export function useSheetContentPullDown(
  _scrollRef: RefObject<ScrollViewInstance | null>,
  _enabled: boolean
): void {}

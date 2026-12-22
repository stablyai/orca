import { useMemo } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { NAV_BAR_HEIGHT } from '../components/nav-bar/NavBar'

// iOS 26 pops a screen from a swipe anywhere on it; the session title's tab swipe owns its top bar (#60325).
// The edge swipe and the Back button still go back from the bar.
export function useBelowTopBarGestureResponseDistance(): { top: number } {
  const { top } = useSafeAreaInsets()
  return useMemo(() => ({ top: top + NAV_BAR_HEIGHT }), [top])
}

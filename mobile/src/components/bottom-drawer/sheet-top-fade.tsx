import { type RefObject, useEffect } from 'react'
import type { ScrollViewInstance } from 'react-native'
import Animated, {
  useAnimatedRef,
  useAnimatedStyle,
  useScrollOffset
} from 'react-native-reanimated'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileEdgeFade } from '../list/MobileEdgeFade'

/** Fades a sheet's rows under their top once scrolled. Goes right before the list, to lie over its top.
 *  The app's own sheets are solid, so it is their colour; a page's can be glass (sheet-top-fade.web.ts). */
export function SheetTopFade(props: { list: RefObject<unknown>; enabled?: boolean }) {
  const { list, enabled = true } = props
  const colors = useMobileColors()
  const scroller = useAnimatedRef<ScrollViewInstance>()
  useEffect(() => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every caller passes the ref of a scroll view or a list.
    scroller(list.current as ScrollViewInstance | null)
  }, [list, scroller])
  const offset = useScrollOffset(scroller)
  const shown = useAnimatedStyle(
    () => ({ opacity: enabled ? Math.min(Math.max(offset.value / spacing.xl, 0), 1) : 0 }),
    [offset, enabled]
  )
  return (
    <Animated.View pointerEvents="none" style={[OVER_LIST, shown]}>
      <MobileEdgeFade edge="top" size={spacing.xl} color={colors.sheetSurface} />
    </Animated.View>
  )
}

const OVER_LIST = { height: spacing.xl, marginBottom: -spacing.xl, zIndex: 1 }

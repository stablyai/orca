import { useContext, useLayoutEffect, useRef, type ReactNode } from 'react'
import { StyleSheet, View, type HostInstance } from 'react-native'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileEdgeFade } from '../list/MobileEdgeFade'
import { PagerScrollContext } from './sheet-page-scroll'

const FULL_AFTER_PX = 12

/** The first box after `bar` in the page, which scrolls under it. */
function nextTo(bar: Element): Element | null {
  let box: Element | null = bar
  while (box && !box.nextElementSibling) {
    box = box.parentElement
  }
  return box?.nextElementSibling ?? null
}

/**
 * Behind a bar that sticks to the top of a glass sheet. Any colour of its own stands off the glass, so
 * it is clear until something has passed under the bar.
 */
export function SheetBarGround(): ReactNode {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const ref = useRef<HostInstance>(null)
  const holdTop = useContext(PagerScrollContext)?.holdTop
  useLayoutEffect(() => holdTop?.(), [holdTop])
  // Before the first paint: a picker opens part-way down its list.
  useLayoutEffect(() => {
    const ground: unknown = ref.current
    const bar = ground instanceof HTMLElement ? ground.parentElement : null
    if (!(ground instanceof HTMLElement) || !bar) {
      return undefined
    }
    const draw = () => {
      const next = nextTo(bar)
      const under = next ? bar.getBoundingClientRect().bottom - next.getBoundingClientRect().top : 0
      ground.style.opacity = String(Math.min(Math.max(under / FULL_AFTER_PX, 0), 1))
    }
    draw()
    // Captured, as a scroll does not bubble.
    document.addEventListener('scroll', draw, { capture: true, passive: true })
    return () => document.removeEventListener('scroll', draw, { capture: true })
  }, [])
  return (
    <View ref={ref} pointerEvents="none" aria-hidden style={styles.ground}>
      <View style={styles.under}>
        <MobileEdgeFade edge="top" size={spacing.xl} color={colors.sheetSurface} />
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Under the bar's own title and buttons.
  ground: {
    ...StyleSheet.absoluteFill,
    zIndex: -1,
    opacity: 0,
    backgroundColor: colors.sheetSurface
  },
  under: { position: 'absolute', top: '100%', left: 0, right: 0, height: spacing.xl }
}))

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated from 'react-native-reanimated'
import { ReadFirst } from '../../components/bottom-drawer/ReadFirst'
import { useMotionState } from '../../components/motion/page-motion'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
import { layout, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

const OUT_MS = 120
const IN_MS = 200
const IN_RISE = 6

type Body = { key: string; node: ReactNode }

export const nextStepBarFrameStylesSheet = themedStyleSheet((colors) => ({
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    gap: spacing.sm,
    paddingHorizontal: layout.screenInset,
    paddingTop: spacing.sm,
    backgroundColor: colors.bgBase
  },
  barOnGroupedPage: { backgroundColor: colors.groupedPage }
}))

/** The bar's frame for a page that only needs its button, e.g. Push on the Commits page. */
export function MobileNextStepButtonBar({
  bottomInset,
  onHeightChange,
  children
}: {
  bottomInset: number
  onHeightChange: (height: number) => void
  children: ReactNode
}) {
  const styles = useThemedStyles(nextStepBarFrameStylesSheet)
  return (
    <ReadFirst
      onLayout={(event) => onHeightChange(event.nativeEvent.layout.height)}
      style={[styles.bar, { bottom: 0, paddingBottom: spacing.md + bottomInset }]}
    >
      {children}
    </ReadFirst>
  )
}

/**
 * Cross-fades the bar's body when its kind changes (the commit box giving way to Push): the old
 * one fades out on top while the new one rises 6 pt into place. Reduce Motion keeps the fades.
 */
export function NextStepBarBodySwap({
  swapKey,
  animateIn,
  children
}: {
  swapKey: string
  /** The bar is coming back after it hid (a commit's refresh), so its first body rises in too. */
  animateIn: boolean
  children: ReactNode
}) {
  const [shownKey, setShownKey] = useState(swapKey)
  const [leaving, setLeaving] = useState<Body | null>(null)
  const [swapped, setSwapped] = useState(animateIn)
  const committed = useRef<Body>({ key: swapKey, node: children })
  if (shownKey !== swapKey) {
    setShownKey(swapKey)
    setSwapped(true)
  }
  useLayoutEffect(() => {
    const previous = committed.current
    committed.current = { key: swapKey, node: children }
    if (previous.key !== swapKey) {
      setLeaving(previous)
    }
  }, [swapKey, children])
  useEffect(() => {
    if (leaving === null) {
      return undefined
    }
    const timer = setTimeout(() => setLeaving(null), OUT_MS)
    return () => clearTimeout(timer)
  }, [leaving])
  return (
    <View>
      <Incoming key={shownKey} animate={swapped}>
        {children}
      </Incoming>
      {leaving ? (
        <View
          style={styles.leaving}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          aria-hidden
        >
          <Outgoing key={leaving.key}>{leaving.node}</Outgoing>
        </View>
      ) : null}
    </View>
  )
}

function Incoming({ animate, children }: { animate: boolean; children: ReactNode }) {
  const [arrived, setArrived] = useState(!animate)
  useEffect(() => setArrived(true), [])
  const motion = useMotionState(
    { opacity: arrived ? 1 : 0, translateY: arrived ? 0 : IN_RISE },
    { duration: IN_MS, curve: EASE_OUT }
  )
  return (
    <Animated.View ref={motion.ref} style={motion.style}>
      {children}
    </Animated.View>
  )
}

function Outgoing({ children }: { children: ReactNode }) {
  const [gone, setGone] = useState(false)
  useEffect(() => setGone(true), [])
  const motion = useMotionState({ opacity: gone ? 0 : 1 }, { duration: OUT_MS, curve: EASE_OUT })
  return (
    <Animated.View ref={motion.ref} style={motion.style}>
      {children}
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  leaving: { position: 'absolute', top: 0, left: 0, right: 0 }
})

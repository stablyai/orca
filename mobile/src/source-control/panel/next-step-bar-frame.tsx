import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import Animated from 'react-native-reanimated'
import { useMotionState } from '../../components/motion/page-motion'
import { EASE_OUT } from '../../components/motion/sheet-motion-values'
import { cn, View } from '../../ui/primitives'

const OUT_MS = 120
const IN_MS = 200
const IN_RISE = 6

type Body = { key: string; node: ReactNode }

/**
 * The bar at the foot of Source Control: Paper's bottom toolbar (top hairline, 8 above, 16 margin)
 * floating over the list, on the page's own ground.
 */
export function NextStepBarFrame({
  grouped = false,
  bottom = 0,
  bottomInset,
  onHeightChange,
  children
}: {
  /** Over a grouped page (the PR tab): the bar takes the page's grey. */
  grouped?: boolean
  /** Lifted above the keyboard while the commit box has focus. */
  bottom?: number
  bottomInset: number
  onHeightChange: (height: number) => void
  children: ReactNode
}) {
  return (
    <View
      onLayout={(event) => onHeightChange(event.nativeEvent.layout.height)}
      className={cn(
        'absolute right-0 left-0 gap-2 px-4 pt-2',
        grouped ? 'bg-background-grouped' : 'bg-background'
      )}
      style={{ bottom, paddingBottom: BAR_BOTTOM_SPACE + bottomInset }}
    >
      <View
        pointerEvents="none"
        className="absolute top-0 right-0 left-0 bg-separator"
        style={{ height: StyleSheet.hairlineWidth }}
      />
      {children}
    </View>
  )
}

// Paper's toolbar pads 8 under its row, above the home indicator.
const BAR_BOTTOM_SPACE = 8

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
  return (
    <NextStepBarFrame bottomInset={bottomInset} onHeightChange={onHeightChange}>
      {children}
    </NextStepBarFrame>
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
          className="absolute top-0 right-0 left-0"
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

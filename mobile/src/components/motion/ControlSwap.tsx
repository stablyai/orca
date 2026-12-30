import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { MotionView } from './css-transition'
import { MOTION_ROLES } from './motion-roles'
import { useMotionState } from './page-motion'
import { EASE_OUT } from './sheet-motion-values'

const { ms, fromScale } = MOTION_ROLES.controlSwap

/** One face of a control, eased in or out from where it is. A hidden one keeps its room; `enters` starts it hidden. */
export function SwapFace({
  shown,
  enters = false,
  touches,
  style,
  children
}: {
  shown: boolean
  enters?: boolean
  touches?: 'none' | 'box-none'
  style?: StyleProp<ViewStyle>
  children: ReactNode
}): React.JSX.Element {
  const [entered, setEntered] = useState(!enters)
  // Before paint: the face is drawn hidden first, so its motion has a start.
  useLayoutEffect(() => setEntered(true), [])
  const on = shown && entered
  const motion = useMotionState(
    { opacity: on ? 1 : 0, scale: on ? 1 : fromScale },
    { duration: ms, curve: EASE_OUT }
  )
  return (
    <MotionView
      ref={motion.ref}
      pointerEvents={touches}
      aria-hidden={shown ? undefined : true}
      style={[style, motion.style]}
    >
      {children}
    </MotionView>
  )
}

/**
 * Eases a control over when what it shows changes (Send, Stop, the mic's states, copy to check).
 * `icon` swaps sit inside a live Pressable: both faces ignore touches and the old one fades out on
 * top, so the press never moves off the control mid-hold.
 */
export function ControlSwap({
  swapKey,
  icon = false,
  children
}: {
  swapKey: string
  icon?: boolean
  children: ReactNode
}): React.JSX.Element {
  const [current, setCurrent] = useState(swapKey)
  const [leaving, setLeaving] = useState<{ key: string; node: ReactNode } | null>(null)
  // What the shown face last drew, for drawing it on its way out.
  const drawn = useRef(children)
  useLayoutEffect(() => {
    drawn.current = children
  })
  if (swapKey !== current) {
    setCurrent(swapKey)
    // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
    setLeaving({ key: current, node: drawn.current })
  }
  useEffect(() => {
    if (!leaving) {
      return undefined
    }
    const gone = setTimeout(() => setLeaving(null), ms)
    return () => clearTimeout(gone)
  }, [leaving])
  const touches = icon ? 'none' : 'box-none'
  return (
    <View pointerEvents={touches} style={styles.slot}>
      {/* Keyed, so a face that comes back before it has gone turns round where it is. */}
      {[
        <SwapFace key={swapKey} shown enters={leaving !== null} touches={touches}>
          {children}
        </SwapFace>,
        icon && leaving && leaving.key !== swapKey ? (
          <SwapFace key={leaving.key} shown={false} touches="none" style={styles.leaving}>
            {leaving.node}
          </SwapFace>
        ) : null
      ]}
    </View>
  )
}

const styles = StyleSheet.create({
  slot: { alignItems: 'center', justifyContent: 'center' },
  leaving: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' }
})

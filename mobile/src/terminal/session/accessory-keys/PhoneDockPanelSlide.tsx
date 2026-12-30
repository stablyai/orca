import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { View, type HostInstance } from 'react-native'
import { MotionView } from '../../../components/motion/css-transition'
import { useThemedStyles } from '../../../theme/themed-styles'
import { DOCK_KEYS_CLOSE_MS, useDockKeysTransition } from './dock-keys-motion'
import { DOCK_TOP_GAP, terminalDockStylesSheet } from './terminal-dock-styles'

/** Slides the open keys up from behind the toolbar and back; they stay drawn until they have gone. */
export function PhoneDockPanelSlide({
  height,
  insets,
  children
}: {
  /** Null closes it. */
  height: number | null
  insets: { left: number; right: number }
  children: (height: number) => ReactNode
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  const [drawn, setDrawn] = useState(height)
  if (height !== null && height !== drawn) {
    setDrawn(height)
  }
  const open = height !== null
  const [raised, setRaised] = useState(false)
  const slideRef = useRef<HostInstance>(null)
  useLayoutEffect(() => {
    // Lays it out below the edge first, or it would have nowhere to slide from.
    slideRef.current?.getBoundingClientRect()
    setRaised(open)
  }, [open])
  useEffect(() => {
    if (open) {
      return undefined
    }
    const gone = setTimeout(() => setDrawn(null), DOCK_KEYS_CLOSE_MS)
    return () => clearTimeout(gone)
  }, [open])
  const transition = useDockKeysTransition(open)
  if (drawn === null) {
    return null
  }
  return (
    <View style={styles.panelWindow} pointerEvents={open ? 'box-none' : 'none'}>
      <MotionView
        ref={slideRef}
        style={[
          styles.panelGround,
          { paddingLeft: insets.left, paddingRight: insets.right },
          { transform: [{ translateY: raised ? 0 : drawn + DOCK_TOP_GAP }] },
          transition
        ]}
      >
        {children(drawn)}
      </MotionView>
    </View>
  )
}

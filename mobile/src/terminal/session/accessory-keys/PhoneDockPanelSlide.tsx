import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { View, type HostInstance } from 'react-native'
import { MotionView } from '../../../components/motion/css-transition'
import { useThemedStyles } from '../../../theme/themed-styles'
import { DOCK_KEYS_CLOSE_MS, useDockKeysTransition } from './dock-keys-motion'
import { DOCK_TOP_GAP, terminalDockStylesSheet } from './terminal-dock-styles'

type Insets = { left: number; right: number }
/** Beside the iPhone Duo's side strip: the edge the panel keeps to, and what it stands on. */
type Beside = { side: 'left' | 'right'; width: number; ground: string }

/** Slides the open keys up from behind the toolbar and back; they stay drawn until they have gone. */
export function PhoneDockPanelSlide({
  height,
  insets,
  beside,
  children
}: {
  /** Null closes it. */
  height: number | null
  insets: Insets
  beside?: Beside
  children: (height: number) => ReactNode
}) {
  const [drawn, setDrawn] = useState(height)
  if (height !== null && height !== drawn) {
    setDrawn(height)
  }
  const open = height !== null
  useEffect(() => {
    if (open) {
      return undefined
    }
    // The slide starts a frame after this, so give it a little longer.
    const gone = setTimeout(() => setDrawn(null), DOCK_KEYS_CLOSE_MS + 50)
    return () => clearTimeout(gone)
  }, [open])
  return drawn === null ? null : (
    <Slide open={open} travel={drawn + DOCK_TOP_GAP} insets={insets} beside={beside}>
      {children(drawn)}
    </Slide>
  )
}

function Slide({
  open,
  travel,
  insets,
  beside,
  children
}: {
  open: boolean
  travel: number
  insets: Insets
  beside?: Beside
  children: ReactNode
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  const transition = useDockKeysTransition(open)
  const windowRef = useRef<HostInstance>(null)
  const slideRef = useRef<HostInstance>(null)
  const [placed, setPlaced] = useState(false)
  useLayoutEffect(() => {
    // Laid out below the edge first, or it would have nowhere to slide from.
    slideRef.current?.getBoundingClientRect()
    setPlaced(true)
  }, [])
  useLayoutEffect(() => {
    const node: unknown = windowRef.current
    if (typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) {
      node.inert = !open
    }
  }, [open])
  return (
    <View
      ref={windowRef}
      style={[
        styles.panelWindow,
        beside && { width: beside.width, [beside.side === 'right' ? 'left' : 'right']: undefined }
      ]}
      pointerEvents={open ? 'box-none' : 'none'}
    >
      <MotionView
        ref={slideRef}
        style={[
          styles.panelGround,
          beside
            ? { backgroundColor: beside.ground }
            : { paddingLeft: insets.left, paddingRight: insets.right },
          { transform: [{ translateY: open && placed ? 0 : travel }] },
          transition
        ]}
      >
        {children}
      </MotionView>
    </View>
  )
}

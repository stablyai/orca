import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type HostInstance,
  type LayoutChangeEvent
} from 'react-native'
import type { EdgeInsets } from 'react-native-safe-area-context'
import { MotionView } from '../../components/motion/css-transition'
import { useMotionState } from '../../components/motion/page-motion'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { useBackClaim } from '../../navigation/use-back-claim'
import { duration, ease } from '../motion/motion-tokens'
import { borderWidth, radius, space } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'

// Paper's Menu board: the menu hangs 4 below its button, on the edge nearer the screen's side.
const ANCHOR_GAP = space[1]
// Not in Paper: how close a menu may come to the safe area's edge.
const EDGE_INSET = space[2]
// Motion board, Menu: scale 0.95 → 1 + fade from the trigger, enter base, exit fast opacity only.
const ENTER_SCALE = 0.95
const ENTER = { duration: duration.base, curve: ease.out }
const EXIT = { duration: duration.fast, curve: ease.out }
// RN's iOS Modal is portrait-only on iPhone unless told otherwise.
const ORIENTATIONS = ['portrait', 'portrait-upside-down', 'landscape'] as const

export type MenuState = {
  open: boolean
  show: () => void
  close: () => void
  // Closes; `run` waits for the menu to be gone so a confirm it opens can present over the screen.
  pick: (run: (() => void) | null) => void
  closed: () => void
}

export function useMenuState(): MenuState {
  const [open, setOpen] = useState(false)
  const pending = useRef<(() => void) | null>(null)
  return {
    open,
    show: () => {
      pending.current = null
      setOpen(true)
    },
    close: () => setOpen(false),
    pick: (run) => {
      pending.current = run
      setOpen(false)
    },
    closed: () => {
      const run = pending.current
      pending.current = null
      run?.()
    }
  }
}

type Box = { x: number; y: number; width: number; height: number }
type Size = { width: number; height: number }

type Placement = {
  left: number
  top: number
  maxHeight: number
  transformOrigin: string
}

// Lines up with the button's nearer edge, below it unless only the space above fits, inside the safe area.
function placeMenu(anchor: Box, size: Size, window: Size, insets: EdgeInsets): Placement {
  // Never pulled in past the button's own edge (Paper draws ⋯ 6 from the edge, the menu flush with it).
  const minLeft = Math.min(insets.left + EDGE_INSET, Math.max(anchor.x, insets.left))
  const maxRight = Math.max(
    window.width - insets.right - EDGE_INSET,
    Math.min(anchor.x + anchor.width, window.width - insets.right)
  )
  const alignLeft = anchor.x + anchor.width / 2 < window.width / 2
  const preferredLeft = alignLeft ? anchor.x : anchor.x + anchor.width - size.width
  const left = Math.max(minLeft, Math.min(preferredLeft, maxRight - size.width))
  const below = anchor.y + anchor.height + ANCHOR_GAP
  const roomBelow = window.height - insets.bottom - EDGE_INSET - below
  const roomAbove = anchor.y - ANCHOR_GAP - insets.top - EDGE_INSET
  const down = size.height <= roomBelow || roomBelow >= roomAbove
  // Long menus scroll instead of running off a short (landscape) screen.
  const maxHeight = Math.max(0, down ? roomBelow : roomAbove)
  const top = down ? below : anchor.y - ANCHOR_GAP - Math.min(size.height, maxHeight)
  return {
    left,
    top,
    maxHeight,
    transformOrigin: `${alignLeft ? 'left' : 'right'} ${down ? 'top' : 'bottom'}`
  }
}

/** The floating panel: placed against `anchorRef`, closed by a tap outside, Back or Escape. */
export function MenuPopover({
  anchorRef,
  menu,
  width,
  children
}: {
  anchorRef: RefObject<HostInstance | null>
  menu: MenuState
  width?: number
  children: ReactNode
}): React.JSX.Element {
  const window = useWindowDimensions()
  const insets = useWindowSafeAreaInsets()
  const { open, close } = menu
  // The Modal outlives `open` by the exit fade.
  const [presented, setPresented] = useState(open)
  if (open && !presented) {
    setPresented(true)
  }
  const [anchor, setAnchor] = useState<Box | null>(null)
  const [size, setSize] = useState<Size | null>(null)

  useLayoutEffect(() => {
    if (open) {
      anchorRef.current?.measureInWindow((x, y, w, h) => setAnchor({ x, y, width: w, height: h }))
    }
  }, [anchorRef, open])

  // A rotation or resize moves the button; the menu closes, as iOS menus do.
  const closeOnResize = useEffectEvent(() => {
    if (open) {
      close()
    }
  })
  useEffect(() => closeOnResize(), [window.width, window.height])

  useEffect(() => {
    if (open || !presented) {
      return
    }
    const timer = setTimeout(() => {
      setPresented(false)
      setAnchor(null)
      setSize(null)
    }, EXIT.duration)
    return () => clearTimeout(timer)
  }, [open, presented])

  const onGone = useEffectEvent(menu.closed)
  const wasPresented = useRef(false)
  useEffect(() => {
    if (presented) {
      wasPresented.current = true
      return
    }
    if (!wasPresented.current) {
      return
    }
    wasPresented.current = false
    // A frame after the Modal unmounts, so iOS has finished dismissing it.
    const frame = requestAnimationFrame(() => onGone())
    return () => cancelAnimationFrame(frame)
  }, [presented])

  // Back (Android, the page's shell) closes the menu before the screen under it.
  useBackClaim(
    open
      ? () => {
          close()
          return true
        }
      : null
  )

  const maxWidth = window.width - insets.left - insets.right - EDGE_INSET * 2
  const placement = anchor && size ? placeMenu(anchor, size, window, insets) : null
  return (
    <Modal
      visible={presented}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={ORIENTATIONS}
      onRequestClose={close}
    >
      {presented ? (
        <>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={close}
            disabled={!open}
            accessible={false}
            importantForAccessibility="no"
            tabIndex={-1}
            aria-hidden
          />
          <MenuPanel
            open={open}
            placement={placement}
            size={[{ maxWidth }, width === undefined ? null : { width: Math.min(width, maxWidth) }]}
            onSize={(next) => setSize((known) => known ?? next)}
            onEscape={close}
          >
            {children}
          </MenuPanel>
        </>
      ) : null}
    </Modal>
  )
}

// Drawn clear and unplaced first, to measure it and to give the enter a drawn element to start from.
function MenuPanel({
  open,
  placement,
  size,
  onSize,
  onEscape,
  children
}: {
  open: boolean
  placement: Placement | null
  size: React.ComponentProps<typeof View>['style']
  onSize: (size: Size) => void
  onEscape: () => void
  children: ReactNode
}): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const [drawn, setDrawn] = useState(false)
  const shown = open && drawn && placement !== null
  const motion = useMotionState(
    { opacity: shown ? 1 : 0, scale: shown || !open ? 1 : ENTER_SCALE },
    shown ? ENTER : EXIT
  )
  const motionRef = motion.ref
  const ref = useCallback(
    (node: unknown) => {
      motionRef(node)
      setDrawn(node != null)
    },
    [motionRef]
  )
  return (
    <MotionView
      ref={ref}
      role="menu"
      onAccessibilityEscape={onEscape}
      onLayout={(event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout
        onSize({ width, height })
      }}
      style={[styles.panel, size, placement ?? styles.unplaced, motion.style]}
    >
      <View style={styles.clip}>
        <ScrollView bounces={false} showsVerticalScrollIndicator={false}>
          {children}
        </ScrollView>
      </View>
    </MotionView>
  )
}

const sheet = uiStyleSheet(({ colors, elevation }) => ({
  panel: {
    position: 'absolute',
    borderRadius: radius.lg,
    backgroundColor: colors.popover,
    ...elevation.menu
  },
  unplaced: { left: EDGE_INSET, top: 0 },
  // Clips row highlights to the ring's inner corner; the panel itself can't clip or iOS drops its shadow.
  clip: {
    flexShrink: 1,
    borderRadius: radius.lg - borderWidth.input,
    overflow: 'hidden'
  }
}))

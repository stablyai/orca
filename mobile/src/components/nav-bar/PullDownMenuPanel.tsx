import { useCallback, useEffect, useState, type ReactNode, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { glassSurface } from '../glass/glass-surface'
import { MotionView } from '../motion/css-transition'
import { MOTION_ROLES } from '../motion/motion-roles'
import { useMotionState } from '../motion/page-motion'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { coverButton } from './menu-button-cover'
import type { PullDownMenuPlacement } from './pull-down-menu-placement'

const { menuOpen, menuClose } = MOTION_ROLES

// Mounted only while placed, so a closed menu in every row of a list carries no motion state.
export function PullDownMenuPanel({
  nodeRef,
  visible,
  placement,
  align,
  anchorRef,
  role = 'menu',
  children
}: {
  nodeRef: RefObject<unknown>
  visible: boolean
  placement: PullDownMenuPlacement
  align: 'start' | 'center' | 'end' | undefined
  anchorRef: RefObject<HostInstance | null>
  /** What it is to a screen reader; null for a card that is not a menu. */
  role?: 'menu' | null
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const { covers, ...box } = placement
  // Drawn small and clear first, then grows: its motion needs a drawn element to start from.
  const [drawn, setDrawn] = useState(false)
  const open = visible && drawn
  // Only once the menu is there to stand in for it, and back as soon as the menu starts to leave.
  useEffect(() => {
    const button = anchorRef.current
    if (!covers || !open || !button) {
      return
    }
    return coverButton(button)
  }, [anchorRef, covers, open])
  const fade = useMotionState(
    { opacity: open ? 1 : 0 },
    { duration: open ? menuOpen.opacityMs : menuClose.opacityMs, curve: EASE_OUT }
  )
  const grow = useMotionState(
    { scale: open ? 1 : visible ? menuOpen.fromScale : menuClose.toScale },
    open ? { spring: menuOpen.spring } : { duration: menuClose.scaleMs, curve: EASE_OUT }
  )
  const growRef = grow.ref
  const outerRef = useCallback(
    (node: unknown) => {
      growRef(node)
      nodeRef.current = node
      setDrawn(node != null)
    },
    [growRef, nodeRef]
  )
  return (
    <MotionView
      ref={outerRef}
      style={[
        styles.placed,
        box,
        // Grows out of the button it hangs from rather than from its own middle.
        {
          transformOrigin: `${'top' in placement ? 'top' : 'bottom'} ${align === 'center' ? 'center' : align === 'start' ? 'left' : 'right'}`
        },
        grow.style
      ]}
    >
      {/* The glass fades itself: under a fading wrapper it would lose its blur until the end. */}
      <MotionView
        ref={fade.ref}
        style={[styles.menu, { maxHeight: placement.maxHeight }, fade.style]}
        accessibilityRole={role ?? undefined}
      >
        {children}
      </MotionView>
    </MotionView>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  placed: { position: 'absolute' },
  // Casts the shadow without overflow: 'hidden', which clips CALayer shadows on iOS.
  menu: {
    borderRadius: radii.menu,
    ...glassSurface('menu', scheme, {
      backgroundColor: colors.sheetGroup,
      shadowColor: '#000',
      shadowOpacity: scheme === 'dark' ? 0.45 : 0.18,
      shadowRadius: 24,
      shadowOffset: { width: 0, height: 10 },
      elevation: 12
    })
  }
}))

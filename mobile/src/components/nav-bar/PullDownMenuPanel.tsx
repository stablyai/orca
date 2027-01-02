import { useCallback, useState, type ReactNode, type RefObject } from 'react'
import { radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MotionView } from '../motion/css-transition'
import { MOTION_ROLES } from '../motion/motion-roles'
import { useMotionState } from '../motion/page-motion'
import { EASE_OUT } from '../motion/sheet-motion-values'
import type { PullDownMenuPlacement } from './pull-down-menu-placement'

const { menuOpen, menuClose } = MOTION_ROLES

// Mounted only while placed, so a closed menu in every row of a list carries no motion state.
export function PullDownMenuPanel({
  nodeRef,
  visible,
  placement,
  align,
  role = 'menu',
  children
}: {
  nodeRef: RefObject<unknown>
  visible: boolean
  placement: PullDownMenuPlacement
  align: 'start' | 'center' | 'end' | undefined
  /** What it is to a screen reader; null for a card that is not a menu. */
  role?: 'menu' | null
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  // Drawn small and clear first, then grows: its motion needs a drawn element to start from.
  const [drawn, setDrawn] = useState(false)
  const open = visible && drawn
  const fade = useMotionState(
    { opacity: open ? 1 : 0 },
    { duration: open ? menuOpen.opacityMs : menuClose.opacityMs, curve: EASE_OUT }
  )
  const grow = useMotionState(
    { scale: open ? 1 : visible ? menuOpen.fromScale : menuClose.toScale },
    { duration: open ? menuOpen.scaleMs : menuClose.opacityMs, curve: EASE_OUT }
  )
  const fadeRef = fade.ref
  const outerRef = useCallback(
    (node: unknown) => {
      fadeRef(node)
      nodeRef.current = node
      setDrawn(node != null)
    },
    [fadeRef, nodeRef]
  )
  return (
    <MotionView ref={outerRef} style={[styles.placed, placement, fade.style]}>
      <MotionView
        ref={grow.ref}
        style={[
          styles.menu,
          { maxHeight: placement.maxHeight },
          // Grows out of the button it hangs from rather than from its own middle.
          {
            transformOrigin: `${'top' in placement ? 'top' : 'bottom'} ${align === 'center' ? 'center' : align === 'start' ? 'left' : 'right'}`
          },
          grow.style
        ]}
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
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup,
    shadowColor: '#000',
    shadowOpacity: scheme === 'dark' ? 0.45 : 0.18,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 10 },
    elevation: 12
  }
}))

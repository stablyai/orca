import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import { Modal, StyleSheet, useWindowDimensions, type HostInstance } from 'react-native'
import type { EdgeInsets } from 'react-native-safe-area-context'
import { MotionView } from '../../components/motion/css-transition'
import { useMotionState } from '../../components/motion/page-motion'
import {
  placePullDownMenu,
  type PullDownMenuPlacement
} from '../../components/nav-bar/pull-down-menu-placement'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { useBackClaim } from '../../navigation/use-back-claim'
import { Pressable } from '../primitives'
import { duration, ease } from '../motion'
import { MenuSurface, PullDownMenuRows, type MenuGroups } from './menu-rows'

// Paper Components › Menu: the custom fallback for UIMenu. Pull-down runs actions (icons trailing,
// groups split by an 8 pt fill band, destructive last); pop-up picks one state (check leading,
// 280 wide). Placement and the action shape come from PullDownMenu's modules. Rows and the
// surface live in menu-rows.tsx, the pop-up's trigger in pop-up-button.tsx.

// Scale 0.95 → 1 from the trigger on the way in; the way out is opacity only.
const MENU_FROM_SCALE = 0.95
// Paper draws the menu 4 under its trigger; the shared placement leaves 6.
const ANCHOR_GAP_TRIM = 2
const EDGE_INSET = 8
const POP_UP_WIDTH = 280

export type MenuAlign = 'end' | 'center' | 'start'

type MenuPlacement = Omit<PullDownMenuPlacement, 'width'> & { width: number }

function placeMenu(args: {
  anchor: { x: number; y: number; width: number; height: number }
  window: { width: number; height: number }
  insets: EdgeInsets
  align: MenuAlign
}): MenuPlacement {
  const { anchor, window, insets, align } = args
  const base = placePullDownMenu({
    anchor,
    window,
    insets,
    align: align === 'center' ? 'center' : 'end'
  })
  const vertical =
    'top' in base
      ? { top: base.top - ANCHOR_GAP_TRIM, maxHeight: base.maxHeight + ANCHOR_GAP_TRIM }
      : { bottom: base.bottom - ANCHOR_GAP_TRIM, maxHeight: base.maxHeight + ANCHOR_GAP_TRIM }
  if (align !== 'start') {
    return { ...vertical, left: base.left, width: base.width }
  }
  const minLeft = insets.left + EDGE_INSET
  const maxRight = window.width - insets.right - EDGE_INSET
  const width = Math.max(0, Math.min(POP_UP_WIDTH, maxRight - minLeft))
  return { ...vertical, left: Math.max(minLeft, Math.min(anchor.x, maxRight - width)), width }
}

// Presents a menu under (or over) its trigger in a window of its own, with Paper's menu motion.
export function MenuLayer({
  visible,
  anchorRef,
  align,
  kind,
  onClose,
  children
}: {
  visible: boolean
  anchorRef: RefObject<HostInstance | null>
  align: MenuAlign
  kind: 'pullDown' | 'popUp'
  onClose: () => void
  children: (closing: boolean) => ReactNode
}) {
  const t = useMobileTranslation()
  const window = useWindowDimensions()
  const insets = useWindowSafeAreaInsets()
  const [placement, setPlacement] = useState<MenuPlacement | null>(null)
  // The window outlives `visible` by the exit fade.
  const [presented, setPresented] = useState(visible)
  if (visible && !presented) {
    setPresented(true)
  }

  useLayoutEffect(() => {
    if (!visible) {
      return
    }
    anchorRef.current?.measureInWindow((x, y, width, height) => {
      setPlacement(placeMenu({ anchor: { x, y, width, height }, window, insets, align }))
    })
  }, [anchorRef, visible, window.width, window.height, insets, align])

  useEffect(() => {
    if (visible || !presented) {
      return
    }
    const timer = setTimeout(() => {
      setPresented(false)
      setPlacement(null)
    }, duration.fast)
    return () => clearTimeout(timer)
  }, [presented, visible])

  useBackClaim(
    visible
      ? () => {
          onClose()
          return true
        }
      : null
  )

  return (
    <Modal visible={presented} transparent animationType="none" onRequestClose={onClose}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onClose}
        disabled={!visible}
        accessibilityLabel={t('components.pullDownMenu.close', 'Close menu')}
      />
      {placement ? (
        <MenuMotion visible={visible} placement={placement} align={align} kind={kind}>
          {children(!visible)}
        </MenuMotion>
      ) : null}
    </Modal>
  )
}

function MenuMotion({
  visible,
  placement,
  align,
  kind,
  children
}: {
  visible: boolean
  placement: MenuPlacement
  align: MenuAlign
  kind: 'pullDown' | 'popUp'
  children: ReactNode
}) {
  // Drawn small and clear first, so the open has a drawn start to grow from.
  const [drawn, setDrawn] = useState(false)
  const open = visible && drawn
  const fade = useMotionState(
    { opacity: open ? 1 : 0 },
    { duration: open ? duration.base : duration.fast, curve: ease.out }
  )
  const grow = useMotionState(
    { scale: open || !visible ? 1 : MENU_FROM_SCALE },
    { duration: duration.base, curve: ease.out }
  )
  const fadeRef = fade.ref
  const outerRef = useCallback(
    (node: unknown) => {
      fadeRef(node)
      setDrawn(node != null)
    },
    [fadeRef]
  )
  const { maxHeight, width, ...position } = placement
  const vertical = 'top' in placement ? 'top' : 'bottom'
  const horizontal = align === 'center' ? 'center' : align === 'start' ? 'left' : 'right'
  return (
    <MotionView
      ref={outerRef}
      style={[
        styles.placed,
        position,
        // A pull-down hugs its rows inside the placed box, against the trigger's side.
        kind === 'pullDown' ? { width } : null,
        kind === 'pullDown' && align !== 'start'
          ? align === 'center'
            ? styles.alignCenter
            : styles.alignEnd
          : null,
        fade.style
      ]}
      pointerEvents="box-none"
    >
      <MotionView
        ref={grow.ref}
        style={[{ transformOrigin: `${vertical} ${horizontal}` }, grow.style]}
      >
        <MenuSurface kind={kind} maxHeight={maxHeight}>
          {children}
        </MenuSurface>
      </MotionView>
    </MotionView>
  )
}

export type MenuProps = {
  visible: boolean
  // The ⋯ button the menu drops from.
  anchorRef: RefObject<HostInstance | null>
  // Groups split by an 8 pt band; a builder runs only while open.
  groups: MenuGroups | (() => MenuGroups)
  align?: 'end' | 'center'
  onClose: () => void
}

// The pull-down: actions from a ⋯ button.
export function Menu({ visible, anchorRef, groups, align = 'end', onClose }: MenuProps) {
  const pending = useRef<(() => void) | null>(null)
  // The rows pressed fade out as they were, not rebuilt for what the press changed.
  const [closedOn, setClosedOn] = useState<MenuGroups | null>(null)
  if (visible && closedOn) {
    setClosedOn(null)
  }

  // The pressed rows go with the menu's window, so a closed menu retains no action closures.
  useEffect(() => {
    if (visible || !closedOn) {
      return
    }
    const timer = setTimeout(() => setClosedOn(null), duration.fast)
    return () => clearTimeout(timer)
  }, [visible, closedOn])

  // An action that opens its own sheet runs once the menu's window is gone; iOS can't present over it.
  useEffect(() => {
    if (visible || !pending.current) {
      return
    }
    const run = pending.current
    pending.current = null
    const timer = setTimeout(() => requestAnimationFrame(run), duration.fast)
    return () => clearTimeout(timer)
  }, [visible])

  const press = (action: ActionSheetAction, shown: MenuGroups) => {
    if (action.closeBeforePress) {
      pending.current = action.onPress
      setClosedOn(shown)
      onClose()
      return
    }
    action.onPress()
    if (!action.skipAutoClose) {
      setClosedOn(shown)
      onClose()
    }
  }
  return (
    <MenuLayer
      visible={visible}
      anchorRef={anchorRef}
      align={align}
      kind="pullDown"
      onClose={onClose}
    >
      {(closing) => {
        const shown = closedOn ?? (typeof groups === 'function' ? groups() : groups)
        return (
          <PullDownMenuRows
            groups={shown}
            onPress={(action) => press(action, shown)}
            interactive={!closing}
          />
        )
      }}
    </MenuLayer>
  )
}

const styles = StyleSheet.create({
  placed: { position: 'absolute' },
  alignEnd: { alignItems: 'flex-end' },
  alignCenter: { alignItems: 'center' }
})

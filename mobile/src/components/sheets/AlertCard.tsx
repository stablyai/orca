import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View
} from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { RouteModal } from '../../navigation/route-modal'
import { useBackClaim } from '../../navigation/use-back-claim'
import {
  currentSoftKeyboardHeight,
  subscribeSoftKeyboard
} from '../../platform/keyboard/keyboard-occlusion'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import {
  InsideBottomDrawerContext,
  useBottomDrawerModalHost,
  useBottomDrawerModalHostBackClaim
} from '../bottom-drawer/bottom-drawer-modal-host-scope'
import { BACKDROP_BUTTON } from '../bottom-drawer/bottom-drawer-styles'
import { HoldTapsContext, useTapHold } from '../bottom-drawer/tap-hold'
import { GLASS_ON, glassSurface } from '../glass/glass-surface'
import { MotionView } from '../motion/css-transition'
import { MOTION_ROLES } from '../motion/motion-roles'
import { useMotionState } from '../motion/page-motion'
import { EASE_OUT, SECOND_TAP_MS } from '../motion/sheet-motion-values'
import { useKeyboardFollow } from '../motion/keyboard-follow'

const { alertIn, alertOut } = MOTION_ROLES
const CARD_WIDTH = 320

type AlertCardProps = {
  visible: boolean
  /** Back or a tap outside; the card's own buttons answer through their handlers. */
  onClose: () => void
  /** False when only a button may answer it. */
  dismissible?: boolean
  onAfterClose?: () => void
  children: ReactNode
}

/** A question in the middle of the screen, on iOS's alert: it settles in from slightly large and fades away. */
export function AlertCard({
  visible,
  onClose,
  dismissible = true,
  onAfterClose,
  children
}: AlertCardProps) {
  const [mounted, setMounted] = useState(visible)
  if (visible && !mounted) {
    setMounted(true)
  }
  // A closing alert leaves as it was: its parent has often cleared what the children draw.
  const shown = useRef(children)
  useLayoutEffect(() => {
    if (visible) {
      shown.current = children
    }
  })
  const { held, hold } = useTapHold()
  // Gone only once no taps are held: its window is what blocks the screen under it.
  useEffect(() => {
    if (visible || !mounted || held) {
      return
    }
    const timer = setTimeout(() => setMounted(false), alertOut.ms)
    return () => clearTimeout(timer)
  }, [visible, mounted, held])
  const closed = useEffectEvent(() => onAfterClose?.())
  const wasMounted = useRef(mounted)
  useEffect(() => {
    if (wasMounted.current && !mounted) {
      closed()
    }
    wasMounted.current = mounted
  }, [mounted])
  const host = useBottomDrawerModalHost()
  const holdHost = host?.hold
  useLayoutEffect(() => (holdHost && mounted ? holdHost() : undefined), [holdHost, mounted])
  if (!mounted || host?.shown === false) {
    return null
  }
  const card = (
    <HoldTapsContext.Provider value={hold}>
      <MountedAlertCard visible={visible} held={held} onClose={onClose} dismissible={dismissible}>
        {/* react-doctor-disable-next-line react-doctor/no-ref-current-in-render */}
        {visible ? children : shown.current}
      </MountedAlertCard>
    </HoldTapsContext.Provider>
  )
  // A shared host owns the only native window; one of its own could not open over it on iOS.
  return host ? (
    card
  ) : (
    <RouteModal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={dismissible ? onClose : undefined}
    >
      {card}
    </RouteModal>
  )
}

/** The keyboard over the window while the alert shows. A page hears nothing of one already up; the app's metrics can be stale. */
function useKeyboardOverAlert(): number {
  const [height, setHeight] = useState(() =>
    Platform.OS === 'web' ? currentSoftKeyboardHeight() : 0
  )
  useEffect(() => subscribeSoftKeyboard(setHeight, () => setHeight(0)), [])
  return height
}

function MountedAlertCard({
  visible,
  held,
  onClose,
  dismissible,
  children
}: Required<Omit<AlertCardProps, 'onAfterClose'>> & { held: boolean }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const window = useWindowDimensions()
  const insets = useWindowSafeAreaInsets()
  const keyboard = useKeyboardOverAlert()
  // Centred in what the keyboard leaves.
  const follow = useKeyboardFollow(keyboard / 2)
  // Drawn large and clear first: its motion needs a drawn element to start from.
  const [drawn, setDrawn] = useState(false)
  useEffect(() => setDrawn(true), [])
  const open = visible && drawn
  const fadeSpec = { duration: open ? alertIn.opacityMs : alertOut.ms, curve: EASE_OUT }
  const scrim = useMotionState({ opacity: open ? 1 : 0 }, fadeSpec)
  const fade = useMotionState({ opacity: open ? 1 : 0 }, fadeSpec)
  const settle = useMotionState(
    { scale: open ? 1 : visible ? alertIn.fromScale : alertOut.toScale },
    open ? { spring: alertIn.spring } : fadeSpec
  )
  const shownAt = useRef(0)
  useEffect(() => {
    if (visible) {
      shownAt.current = performance.now()
      return () => Keyboard.dismiss()
    }
    return undefined
  }, [visible])
  const dismiss = () => {
    if (dismissible) {
      onClose()
    }
    return true
  }
  const back = visible ? dismiss : null
  useBackClaim(back)
  useBottomDrawerModalHostBackClaim(back)
  return (
    <View
      style={styles.overlay}
      pointerEvents={visible || held ? 'auto' : 'none'}
      onAccessibilityEscape={visible ? dismiss : undefined}
      accessibilityViewIsModal
      aria-modal
      role="alertdialog"
    >
      <MotionView ref={scrim.ref} style={[styles.scrim, scrim.style]}>
        <Pressable
          style={BACKDROP_BUTTON}
          disabled={!dismissible}
          onPress={() => {
            // The second half of the double tap that opened the alert lands here.
            if (visible && performance.now() - shownAt.current >= SECOND_TAP_MS) {
              onClose()
            }
          }}
          accessibilityRole="button"
          accessibilityLabel={t('components.mountedBottomDrawer.dismissDrawer', 'Dismiss drawer')}
        />
      </MotionView>
      <MotionView pointerEvents="box-none" style={[styles.follow, follow]}>
        <MotionView ref={settle.ref} style={[styles.place, settle.style]}>
          {/* The glass fades itself: under a fading wrapper it would lose its blur until the end. */}
          <MotionView
            ref={fade.ref}
            testID="alert-card"
            style={[
              styles.card,
              {
                maxHeight: Math.max(
                  0,
                  window.height - insets.top - Math.max(insets.bottom, keyboard) - 2 * spacing.xl
                )
              },
              fade.style
            ]}
          >
            <ScrollView
              pointerEvents={held ? 'none' : undefined}
              bounces={false}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.content}
            >
              <InsideBottomDrawerContext.Provider value>
                {children}
              </InsideBottomDrawerContext.Provider>
            </ScrollView>
          </MotionView>
        </MotionView>
      </MotionView>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  // Over any sheet that asked.
  overlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 1100,
    elevation: 1100,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl
  },
  scrim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: GLASS_ON ? 'rgba(0, 0, 0, 0.3)' : 'rgba(0, 0, 0, 0.5)'
  },
  follow: { width: '100%', alignItems: 'center' },
  place: { width: '100%', maxWidth: CARD_WIDTH },
  card: {
    borderRadius: radii.alert,
    overflow: 'hidden',
    ...glassSurface('sheet', scheme, { backgroundColor: colors.sheetSurface })
  },
  content: { padding: spacing.lg, paddingTop: 22 }
}))

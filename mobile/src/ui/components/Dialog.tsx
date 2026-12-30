import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from 'react'
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions
} from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useMotionState, type MotionSpec } from '../../components/motion/page-motion'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { haptics } from '../motion/haptics'
import { duration, ease } from '../motion/motion-tokens'
import { pressScaleDimStyle } from '../motion/press-motion'
import { borderWidth, controlHeight, radius, space } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { Text } from './Text'

export type DialogAction = {
  label: string
  onPress: () => void
  // Red text, never a filled red button.
  destructive?: boolean
}

// M3 basic dialog width.
const ALERT_WIDTH = 280
const ALERT_PADDING = space[6]
const ALERT_BUTTON_GAP = space[2]
// Two buttons side by side at this width each; a label that needs more stacks them.
const ALERT_BUTTON_MIN_WIDTH = (ALERT_WIDTH - 2 * ALERT_PADDING - ALERT_BUTTON_GAP) / 2
// Card enter: Paper's custom menu motion (scale 0.95 → 1 + fade, base); exits fade over fast.
const CARD_ENTER_SCALE = 0.95
const DIALOG_ENTER: MotionSpec = { duration: duration.base, curve: ease.out }
export const DIALOG_EXIT: MotionSpec = { duration: duration.fast, curve: ease.out }

const sheet = uiStyleSheet(({ colors, elevation }) => ({
  boxNone: { pointerEvents: 'box-none' },
  none: { pointerEvents: 'none' },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: colors.overlay },
  center: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  card: {
    // Paper's ring is a shadow outside the 280; the theme's ring is a border inside the width.
    width: ALERT_WIDTH + 2 * borderWidth.input,
    padding: ALERT_PADDING,
    gap: space[5],
    borderRadius: radius.xl,
    backgroundColor: colors.popover,
    ...elevation.modal
  },
  body: { flexGrow: 0, flexShrink: 1 },
  bodyContent: { gap: space[2] },
  centeredText: { textAlign: 'center' },
  // wrap-reverse stacks a pair that doesn't fit with the verb on top and Cancel under it.
  buttons: { flexDirection: 'row', flexWrap: 'wrap-reverse', gap: ALERT_BUTTON_GAP },
  buttonTarget: { flexGrow: 1, flexShrink: 1, minWidth: ALERT_BUTTON_MIN_WIDTH },
  button: {
    flexGrow: 1,
    minHeight: controlHeight.default,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space[2],
    paddingVertical: space[2],
    borderRadius: radius.full,
    backgroundColor: colors.fill
  }
}))

// Keeps the dialog mounted through its exit; `shown` turns true a commit after mount (and once
// `ready`) so the entrance has a start to run from.
export function useDialogPresence(
  visible: boolean,
  ready: boolean,
  onExited: (() => void) | undefined
) {
  const [presented, setPresented] = useState(visible)
  if (visible && !presented) {
    setPresented(true)
  }
  // A frame after the Modal unmounts: iOS won't present another Modal while this one leaves.
  const wasPresented = useRef(presented)
  const exited = useEffectEvent(() => onExited?.())
  useEffect(() => {
    if (presented || !wasPresented.current) {
      wasPresented.current = presented
      return undefined
    }
    wasPresented.current = false
    const frame = requestAnimationFrame(exited)
    return () => cancelAnimationFrame(frame)
  }, [presented])
  // One answer per frame, so a double tap or a key repeat can't fire twice before the caller's
  // hide lands; by the next frame `visible` gates, or a handler that kept it open gets it back.
  const answered = useRef(false)
  const answer = (handler: () => void) => (): void => {
    if (!visible || answered.current) {
      return
    }
    answered.current = true
    requestAnimationFrame(() => {
      answered.current = false
    })
    handler()
  }
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (visible) {
      if (ready) {
        setShown(true)
      }
      return undefined
    }
    setShown(false)
    const leave = setTimeout(() => setPresented(false), duration.fast)
    return () => clearTimeout(leave)
  }, [visible, ready])
  return { presented, shown, answer }
}

export function DialogModal({
  visible,
  shown,
  onCancel,
  scrimLabel,
  children
}: {
  visible: boolean
  shown: boolean
  onCancel: () => void
  // Given when a tap on the scrim cancels.
  scrimLabel?: string
  children: ReactNode
}): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const scrim = useMotionState({ opacity: shown ? 1 : 0 }, shown ? DIALOG_ENTER : DIALOG_EXIT)
  // Shell Back on the page; native Back arrives as onRequestClose, the page's Escape too.
  useBackClaim(
    visible
      ? () => {
          onCancel()
          return true
        }
      : null
  )
  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={['portrait', 'landscape']}
      onRequestClose={onCancel}
    >
      <View style={[StyleSheet.absoluteFill, visible ? styles.boxNone : styles.none]}>
        <MotionView ref={scrim.ref} style={[styles.scrim, scrim.style]}>
          {scrimLabel !== undefined ? (
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={onCancel}
              disabled={!visible}
              role="button"
              accessibilityLabel={scrimLabel}
            />
          ) : null}
        </MotionView>
        {children}
      </View>
    </Modal>
  )
}

export type AlertDialogProps = {
  visible: boolean
  // Says what happens; two lines at most.
  title: string
  message?: string
  // The caller hides the dialog from both handlers.
  action: DialogAction
  cancelLabel: string
  // Cancel, Escape and Back.
  onCancel: () => void
  onExited?: () => void
}

/**
 * Alert for rare, irreversible actions: Cancel leading, the verb trailing.
 * Open the next dialog or sheet from `onExited`, which runs once this one's Modal is gone.
 */
export function AlertDialog(props: AlertDialogProps): React.JSX.Element | null {
  const { presented, shown, answer } = useDialogPresence(props.visible, true, props.onExited)
  if (!presented) {
    return null
  }
  const { action } = props
  return (
    <AlertDialogCard
      {...props}
      shown={shown}
      onCancel={answer(props.onCancel)}
      action={{ ...action, onPress: answer(destructiveAware(action)) }}
    />
  )
}

// A destructive pick lands with a medium impact, in the frame it fires.
export function destructiveAware(action: DialogAction): () => void {
  return () => {
    if (action.destructive) {
      haptics.heavyLanding()
    }
    action.onPress()
  }
}

function AlertDialogCard({
  visible,
  shown,
  title,
  message,
  action,
  cancelLabel,
  onCancel
}: AlertDialogProps & { shown: boolean }): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const window = useWindowDimensions()
  const insets = useWindowSafeAreaInsets()
  const titleId = useId()
  // The card scales in on its first entrance only; a reopen mid-exit just fades back.
  const [entered, setEntered] = useState(shown)
  if (shown && !entered) {
    setEntered(true)
  }
  const card = useMotionState(
    { opacity: shown ? 1 : 0, scale: entered ? 1 : CARD_ENTER_SCALE },
    shown ? DIALOG_ENTER : DIALOG_EXIT
  )
  // A long message under the largest text sizes scrolls; the buttons stay on the card.
  const maxHeight = window.height - insets.top - insets.bottom - 2 * space[6]
  return (
    <DialogModal visible={visible} shown={shown} onCancel={onCancel}>
      <View style={[styles.center, styles.boxNone]}>
        <MotionView
          ref={card.ref}
          role="alertdialog"
          aria-modal
          aria-labelledby={titleId}
          style={[styles.card, { maxHeight }, card.style]}
        >
          <ScrollView
            style={styles.body}
            contentContainerStyle={styles.bodyContent}
            alwaysBounceVertical={false}
          >
            <Text nativeID={titleId} weight="semibold" role="heading" style={styles.centeredText}>
              {title}
            </Text>
            {message ? (
              <Text variant="footnote" tone="mutedForeground" style={styles.centeredText}>
                {message}
              </Text>
            ) : null}
          </ScrollView>
          <View style={styles.buttons}>
            <AlertButton label={cancelLabel} onPress={onCancel} disabled={!visible} />
            <AlertButton
              label={action.label}
              onPress={action.onPress}
              disabled={!visible}
              tone={action.destructive ? 'dangerText' : 'foreground'}
              verb
            />
          </View>
        </MotionView>
      </View>
    </DialogModal>
  )
}

function AlertButton({
  label,
  onPress,
  disabled,
  tone = 'foreground',
  verb = false
}: {
  label: string
  onPress: () => void
  disabled: boolean
  tone?: 'foreground' | 'dangerText'
  verb?: boolean
}): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const reduceMotion = useReduceMotion()
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      role="button"
      hitSlop={Platform.OS === 'android' ? 2 : undefined}
      style={styles.buttonTarget}
    >
      {({ pressed }) => (
        <MotionView style={[styles.button, pressScaleDimStyle(pressed, reduceMotion)]}>
          <Text tone={tone} weight={verb ? 'semibold' : undefined} style={styles.centeredText}>
            {label}
          </Text>
        </MotionView>
      )}
    </Pressable>
  )
}

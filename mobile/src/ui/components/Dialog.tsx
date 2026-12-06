import { useEffect, useState, type ReactNode } from 'react'
import { Modal, StyleSheet } from 'react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useMotionState } from '../../components/motion/page-motion'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { MotionSurface, Pressable, View } from '../primitives'
import { pressFillStyle, pressScaleStyle } from '../press'
import { duration, ease } from '../motion'
import { useUiColors } from '../theme/use-ui-colors'
import { Text } from './Text'

// Paper Components › Dialog: the custom alert (280 wide, radius 28, Cancel leading, verb trailing)
// and the bottom action sheet (destructive on top, Cancel apart). Prefer Undo over either.

// Paper's action sheet sits 34 above the screen edge (the home indicator's safe area).
const ACTION_SHEET_BOTTOM = 34

export type AlertDialogContent = {
  // Says what happens; two lines at most.
  title: string
  message?: string
  cancelLabel: string
  // A 1–2 word verb, never "OK".
  confirmLabel: string
  destructive?: boolean
  onConfirm: () => void
  // Every way out: Cancel, Back, and after the verb has run.
  onClose: () => void
}

export type ActionSheetItem = { label: string; destructive?: boolean; onPress: () => void }

export type ActionSheetContent = {
  message?: string
  // At most three, so four buttons with Cancel; destructive ones go on top.
  actions: readonly ActionSheetItem[]
  cancelLabel: string
  // Every way out: Cancel, the scrim, Back, and after an action has run.
  onClose: () => void
}

// The alert drawn over its parent (scrim + centred card), for a window that is already up.
export function AlertDialogLayer({
  title,
  message,
  cancelLabel,
  confirmLabel,
  destructive = false,
  onConfirm,
  onClose
}: AlertDialogContent) {
  const reduceMotion = useReduceMotion()
  return (
    <View className="absolute inset-0 items-center justify-center">
      {/* An alert waits for an answer: the scrim doesn't dismiss it. */}
      <View className="absolute inset-0 bg-overlay" />
      <View
        accessibilityRole="alert"
        accessibilityViewIsModal
        className="w-70 gap-5 rounded-xl bg-popover p-6 shadow-modal"
      >
        <View className="gap-2">
          <Text variant="headline" accessibilityRole="header" className="text-center">
            {title}
          </Text>
          {message ? (
            <Text variant="footnote" tone="muted" className="text-center">
              {message}
            </Text>
          ) : null}
        </View>
        <View className="flex-row gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={cancelLabel}
            onPress={onClose}
            className="flex-1"
          >
            {({ pressed }) => (
              <MotionSurface
                className="h-11 items-center justify-center rounded-full bg-fill"
                style={pressScaleStyle(pressed, reduceMotion)}
              >
                <Text numberOfLines={1}>{cancelLabel}</Text>
              </MotionSurface>
            )}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={confirmLabel}
            onPress={() => {
              onConfirm()
              onClose()
            }}
            className="flex-1"
          >
            {({ pressed }) => (
              <MotionSurface
                className="h-11 items-center justify-center rounded-full bg-fill"
                style={pressScaleStyle(pressed, reduceMotion)}
              >
                <Text
                  variant="headline"
                  tone={destructive ? 'danger' : 'foreground'}
                  numberOfLines={1}
                >
                  {confirmLabel}
                </Text>
              </MotionSurface>
            )}
          </Pressable>
        </View>
      </View>
    </View>
  )
}

function Hairline() {
  return <View className="h-[0.5px] bg-separator" />
}

// The action sheet drawn over its parent (scrim + bottom cards), for a window that is already up.
export function ActionSheetLayer({ message, actions, cancelLabel, onClose }: ActionSheetContent) {
  const colors = useUiColors()
  const insets = useWindowSafeAreaInsets()
  const ordered = [
    ...actions.filter((action) => action.destructive),
    ...actions.filter((action) => !action.destructive)
  ]
  return (
    <View className="absolute inset-0">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={cancelLabel}
        onPress={onClose}
        className="absolute inset-0 bg-overlay"
      />
      <View
        accessibilityViewIsModal
        className="absolute right-0 bottom-0 left-0 gap-2 px-4"
        style={{ paddingBottom: Math.max(ACTION_SHEET_BOTTOM, insets.bottom) }}
      >
        <View className="overflow-hidden rounded-lg bg-popover">
          {message ? (
            <Text variant="footnote" tone="muted" className="px-4 py-3 text-center">
              {message}
            </Text>
          ) : null}
          {ordered.map((action, index) => (
            <View key={action.label}>
              {message || index > 0 ? <Hairline /> : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={action.label}
                onPress={() => {
                  action.onPress()
                  onClose()
                }}
              >
                {({ pressed }) => (
                  <MotionSurface
                    className="h-13 items-center justify-center"
                    style={pressFillStyle(pressed, colors.fillPressed)}
                  >
                    <Text tone={action.destructive ? 'danger' : 'foreground'} numberOfLines={1}>
                      {action.label}
                    </Text>
                  </MotionSurface>
                )}
              </Pressable>
            </View>
          ))}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={cancelLabel} onPress={onClose}>
          {({ pressed }) => (
            <MotionSurface
              className="h-13 items-center justify-center rounded-lg"
              style={pressFillStyle(pressed, colors.fillPressed, colors.popover)}
            >
              <Text variant="headline" numberOfLines={1}>
                {cancelLabel}
              </Text>
            </MotionSurface>
          )}
        </Pressable>
      </View>
    </View>
  )
}

// Fades in over 200 and out over 150; the window stays up until the fade-out ends.
function DialogWindow({
  visible,
  onRequestClose,
  children
}: {
  visible: boolean
  onRequestClose: () => void
  children: ReactNode
}) {
  const [mounted, setMounted] = useState(visible)
  if (visible && !mounted) {
    setMounted(true)
  }
  // Mounts clear, then turns visible a commit later so the fade has a start.
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (visible) {
      setShown(true)
      return undefined
    }
    setShown(false)
    const timer = setTimeout(() => setMounted(false), duration.fast)
    return () => clearTimeout(timer)
  }, [visible])
  const fade = useMotionState(
    { opacity: shown ? 1 : 0 },
    { duration: shown ? duration.base : duration.fast, curve: ease.out }
  )
  useBackClaim(
    visible
      ? () => {
          onRequestClose()
          return true
        }
      : null
  )
  if (!mounted) {
    return null
  }
  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onRequestClose}
    >
      <MotionView
        ref={fade.ref}
        pointerEvents={visible ? 'auto' : 'none'}
        style={[StyleSheet.absoluteFill, fade.style]}
      >
        {children}
      </MotionView>
    </Modal>
  )
}

export type DialogProps = AlertDialogContent & { visible: boolean }

// A centred alert for rare, irreversible actions. Back cancels.
export function Dialog({ visible, ...content }: DialogProps) {
  return (
    <DialogWindow visible={visible} onRequestClose={content.onClose}>
      <AlertDialogLayer {...content} />
    </DialogWindow>
  )
}

export type ActionSheetProps = ActionSheetContent & { visible: boolean }

// Choices about an action the person started, e.g. discard or keep a draft. Scrim tap and Back cancel.
export function ActionSheet({ visible, ...content }: ActionSheetProps) {
  return (
    <DialogWindow visible={visible} onRequestClose={content.onClose}>
      <ActionSheetLayer {...content} />
    </DialogWindow>
  )
}

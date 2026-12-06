import type { ReactNode } from 'react'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { pressScaleStyle } from '../../ui/press'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'

type ContentProps = {
  /** Above a centred title, e.g. a security confirm's shield tile. */
  media?: ReactNode
  title: string
  message?: string
  /** Under the message, e.g. what a security confirm grants, one row each. */
  details?: ReactNode
  confirmLabel?: string
  /** `null` drops the Cancel button, for a notice that only needs acknowledging. */
  cancelLabel?: string | null
  destructive?: boolean
  /** Optional for a notice, whose one button only dismisses. */
  onConfirm?: () => void
  /** The Cancel button's own answer, e.g. Decline; closing any other way calls only `onCancel`. */
  onCancelPress?: () => void
  onCancel: () => void
}

type Props = ContentProps & {
  visible: boolean
  /** False when only an answer may close it, e.g. a page blocked until it gets one. */
  dismissible?: boolean
}

// The confirm stays a sheet (screens swap ConfirmContent into an open sheet, and iOS can't present
// an alert window over it); its content is Paper's alert: centred text, Cancel leading, verb trailing.
export function ConfirmModal({ visible, dismissible, ...content }: Props) {
  return (
    <BottomDrawer visible={visible} onClose={content.onCancel} dismissible={dismissible}>
      <ConfirmContent {...content} />
    </BottomDrawer>
  )
}

// Paper Components › Dialog (alert): 24 in from the sheet's edge, 20 between the text and the
// buttons, two 44 capsules on fill; destructive is red text, never a red fill.
export function ConfirmContent({
  media,
  title,
  message,
  details,
  confirmLabel,
  cancelLabel,
  destructive = false,
  onConfirm,
  onCancelPress,
  onCancel
}: ContentProps) {
  const t = useMobileTranslation()
  const reduceMotion = useReduceMotion()
  const cancel = cancelLabel ?? t('common.cancel', 'Cancel')
  const confirm = confirmLabel ?? t('common.confirm', 'Confirm')
  return (
    <View className="gap-5 px-2 pt-1 pb-2">
      <View className="gap-2">
        {media ? <View className="items-center pb-1">{media}</View> : null}
        <Text variant="headline" accessibilityRole="header" className="text-center">
          {title}
        </Text>
        {message ? (
          <Text variant="footnote" tone="muted" className="text-center">
            {message}
          </Text>
        ) : null}
        {details}
      </View>
      <View className="flex-row gap-2">
        {cancelLabel === null ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={cancel}
            className="flex-1"
            onPress={() => {
              onCancelPress?.()
              onCancel()
            }}
          >
            {({ pressed }) => (
              <MotionSurface
                className="h-11 items-center justify-center rounded-full bg-fill px-4"
                style={pressScaleStyle(pressed, reduceMotion)}
              >
                <Text numberOfLines={1}>{cancel}</Text>
              </MotionSurface>
            )}
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={confirm}
          className="flex-1"
          onPress={() => {
            onConfirm?.()
            onCancel()
          }}
        >
          {({ pressed }) => (
            <MotionSurface
              className="h-11 items-center justify-center rounded-full bg-fill px-4"
              style={pressScaleStyle(pressed, reduceMotion)}
            >
              <Text
                variant="headline"
                tone={destructive ? 'danger' : 'foreground'}
                numberOfLines={1}
              >
                {confirm}
              </Text>
            </MotionSurface>
          )}
        </Pressable>
      </View>
    </View>
  )
}

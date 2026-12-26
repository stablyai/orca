import type { ReactNode } from 'react'
import { View, Text, Pressable } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, radii, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import { MobilePendingButton } from '../controls/MobilePendingButton'

type ContentProps = {
  /** Above a centred title, e.g. a security confirm's shield tile. */
  media?: ReactNode
  title: string
  message?: string | readonly string[]
  /** Under the message, e.g. what a security confirm grants, one row each. */
  details?: ReactNode
  confirmLabel?: string
  /** `null` drops the Cancel button, for a notice that only needs acknowledging. */
  cancelLabel?: string | null
  destructive?: boolean
  /** The confirm waits for `details`, then runs with the sheet open: the caller closes it, or shows what went wrong. */
  confirmInSheet?: { ready: boolean; busy: boolean }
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
  onAfterClose?: () => void
}

export function ConfirmModal({ visible, dismissible, onAfterClose, ...content }: Props) {
  return (
    <BottomDrawer
      visible={visible}
      onClose={content.onCancel}
      onAfterClose={onAfterClose}
      dismissible={dismissible}
    >
      <ConfirmContent {...content} />
    </BottomDrawer>
  )
}

export function ConfirmContent({
  media,
  title,
  message,
  details,
  confirmLabel,
  cancelLabel,
  destructive = false,
  confirmInSheet,
  onConfirm,
  onCancelPress,
  onCancel
}: ContentProps) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const messageStyle = [styles.message, styles.text, media ? styles.centred : null]
  const messageLines = typeof message === 'string' || !message ? null : keyedMessageLines(message)
  return (
    <>
      <View style={styles.content}>
        {media ? <View style={styles.media}>{media}</View> : null}
        <Text style={[styles.title, styles.text, media ? styles.centred : null]}>{title}</Text>
        {typeof message === 'string' ? (
          message ? (
            <Text style={messageStyle}>{message}</Text>
          ) : null
        ) : (
          messageLines?.map((entry) => (
            <Text key={entry.key} style={messageStyle}>
              {entry.text}
            </Text>
          ))
        )}
        {details}
      </View>
      <View style={styles.buttons}>
        {cancelLabel === null ? null : (
          <Pressable
            style={({ pressed }) => [
              styles.button,
              styles.cancelButton,
              confirmInSheet && styles.middle,
              pressed && styles.pressed
            ]}
            disabled={confirmInSheet?.busy}
            onPress={() => {
              onCancelPress?.()
              onCancel()
            }}
          >
            <Text style={styles.cancelText}>{cancelLabel ?? t('common.cancel', 'Cancel')}</Text>
          </Pressable>
        )}
        {confirmInSheet ? (
          <MobilePendingButton
            label={confirmLabel ?? t('common.confirm', 'Confirm')}
            numberOfLines={0}
            pending={confirmInSheet.busy}
            disabled={!confirmInSheet.ready}
            onPress={() => onConfirm?.()}
            spinnerColor={destructive ? colors.onStatusRed : colors.bgBase}
            style={[
              styles.button,
              styles.middle,
              destructive ? styles.destructiveButton : styles.confirmButton
            ]}
            labelStyle={[destructive ? styles.destructiveText : styles.confirmText, styles.centred]}
          />
        ) : (
          <Pressable
            style={({ pressed }) => [
              styles.button,
              destructive ? styles.destructiveButton : styles.confirmButton,
              pressed && styles.pressed
            ]}
            onPress={() => {
              onConfirm?.()
              onCancel()
            }}
          >
            <Text style={destructive ? styles.destructiveText : styles.confirmText}>
              {confirmLabel ?? t('common.confirm', 'Confirm')}
            </Text>
          </Pressable>
        )}
      </View>
    </>
  )
}

function keyedMessageLines(lines: readonly string[]): { key: string; text: string }[] {
  const seen = new Map<string, number>()
  const entries: { key: string; text: string }[] = []
  for (const line of lines) {
    if (!line) {
      continue
    }
    const occurrence = seen.get(line) ?? 0
    seen.set(line, occurrence + 1)
    entries.push({ key: `${line}:${occurrence}`, text: line })
  }
  return entries
}

const stylesSheet = themedStyleSheet((colors) => ({
  content: {
    paddingBottom: spacing.lg
  },
  // The title and message sit on the sheet's header edge (its groups' row text); details and buttons on the groups' edge.
  text: { paddingHorizontal: spacing.lg },
  media: { alignItems: 'center', marginBottom: spacing.md },
  centred: { textAlign: 'center' },
  title: {
    ...type.navTitle,
    color: colors.textPrimary
  },
  message: {
    ...type.footnote,
    color: colors.textSecondary,
    marginTop: spacing.xs
  },
  buttons: {
    flexDirection: 'row',
    gap: spacing.sm
  },
  button: {
    flex: 1,
    paddingVertical: spacing.sm + 2,
    borderRadius: radii.control,
    alignItems: 'center'
  },
  middle: { justifyContent: 'center' },
  cancelButton: {
    backgroundColor: colors.sheetGroup
  },
  confirmButton: {
    backgroundColor: colors.textPrimary
  },
  destructiveButton: {
    backgroundColor: colors.statusRed
  },
  pressed: {
    opacity: 0.7
  },
  cancelText: {
    ...type.button,
    color: colors.textSecondary
  },
  confirmText: {
    ...type.button,
    color: colors.bgBase
  },
  // The desktop's destructive-foreground: dark ink on dark's light red, white on light's.
  destructiveText: {
    ...type.button,
    color: colors.onStatusRed
  }
}))

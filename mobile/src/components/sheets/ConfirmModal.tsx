import { useState, type ReactNode } from 'react'
import { View, Text } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { spacing, radii, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import { ReadFirst } from '../bottom-drawer/ReadFirst'
import { useHoldTaps, useReadBeforePress } from '../bottom-drawer/second-tap-guard'
import { MobilePendingButton } from '../controls/MobilePendingButton'
import { useTapAfterFlick } from '../list/use-tap-after-flick'

type ContentProps = {
  /** Above a centred title, e.g. a security confirm's shield tile. */
  media?: ReactNode
  title: string
  /** Between the title and the message, e.g. the computer's pill. */
  subtitle?: ReactNode
  message?: string | readonly string[]
  /** Under the message, e.g. what a security confirm grants, one row each. */
  details?: ReactNode
  /** What `details` say, where they can change, or which question it is, where the next can read the same. */
  detailsId?: string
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
}

export function ConfirmModal({ visible, dismissible, ...content }: Props) {
  return (
    <BottomDrawer visible={visible} onClose={content.onCancel} dismissible={dismissible}>
      <ConfirmContent {...content} />
    </BottomDrawer>
  )
}

export function ConfirmContent({
  media,
  title,
  subtitle,
  message,
  details,
  detailsId,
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
  const holdTaps = useHoldTaps()
  // Pulling a sheet with unsaved text brings the question up, and its answer comes right behind.
  const cancel = useTapAfterFlick(() => {
    holdTaps()
    onCancelPress?.()
    onCancel()
  }, confirmInSheet?.busy === true)
  const wasRead = useReadBeforePress(
    [title, message, confirmLabel, confirmInSheet?.ready, detailsId].flat().join('\n')
  )
  const confirm = useTapAfterFlick(
    () => {
      if (!wasRead()) {
        return
      }
      holdTaps()
      if (destructive) {
        triggerMediumImpact()
      }
      onConfirm?.()
      if (!confirmInSheet) {
        onCancel()
      }
    },
    confirmInSheet !== undefined && (confirmInSheet.busy || !confirmInSheet.ready)
  )
  const messageStyle = [styles.message, styles.text, media ? styles.centred : null]
  const messageLines = typeof message === 'string' || !message ? null : keyedMessageLines(message)
  return (
    <>
      <View style={styles.content}>
        {media ? <View style={styles.media}>{media}</View> : null}
        <Text
          style={[styles.title, styles.text, media ? styles.centred : null]}
          accessibilityRole="header"
        >
          {title}
        </Text>
        {subtitle ? <View style={[styles.subtitle, styles.text]}>{subtitle}</View> : null}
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
      {/* Keyed, so when another question takes this one's place a tap on this one can't answer it. */}
      <ReadFirst key={[title, message, confirmLabel].flat().join('\n')} style={styles.buttons}>
        {cancelLabel === null ? null : (
          <MobilePendingButton
            label={cancelLabel ?? t('common.cancel', 'Cancel')}
            numberOfLines={0}
            disabled={confirmInSheet?.busy}
            {...cancel}
            spinnerColor={colors.textSecondary}
            style={[styles.button, styles.cancelButton]}
            labelStyle={styles.cancelText}
          />
        )}
        <MobilePendingButton
          label={confirmLabel ?? t('common.confirm', 'Confirm')}
          numberOfLines={0}
          pending={confirmInSheet?.busy}
          disabled={confirmInSheet?.ready === false}
          {...confirm}
          spinnerColor={destructive ? colors.onStatusRed : colors.bgBase}
          style={[styles.button, destructive ? styles.destructiveButton : styles.confirmButton]}
          labelStyle={destructive ? styles.destructiveText : styles.confirmText}
        />
      </ReadFirst>
    </>
  )
}

/** For a sheet that holds unsaved text: `leave` and every other way out ask first, in the sheet's own place.
 *  Leaving the question any way but Discard goes back to the text. */
export function useDiscardQuestion({
  unsaved,
  subject,
  onClose
}: {
  unsaved: boolean
  subject: string
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const [discard, setDiscard] = useState<{ run: () => void } | null>(null)
  if (discard && !unsaved) {
    setDiscard(null)
  }
  const keep = () => setDiscard(null)
  const question = discard ? (
    <ConfirmContent
      title={t('automations.mobile.discardChangesTitle', 'Discard changes?')}
      message={subject}
      confirmLabel={t('automations.mobile.discard', 'Discard')}
      cancelLabel={t('automations.mobile.keepEditing', 'Keep editing')}
      destructive
      confirmInSheet={{ ready: true, busy: false }}
      // It stays up as the sheet leaves, and goes with the text.
      onConfirm={discard.run}
      onCancel={keep}
    />
  ) : null
  return {
    leave: (run: () => void) => (unsaved ? setDiscard({ run }) : run()),
    question,
    dismissProps: {
      dismissible: !unsaved,
      onDismissBlocked: discard ? keep : () => setDiscard({ run: onClose })
    }
  }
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
  subtitle: { flexDirection: 'row', marginTop: 6, marginBottom: 4 },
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
    minHeight: 48,
    paddingVertical: spacing.sm + 2,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center'
  },
  cancelButton: {
    backgroundColor: colors.sheetGroup
  },
  confirmButton: {
    backgroundColor: colors.textPrimary
  },
  destructiveButton: {
    backgroundColor: colors.statusRed
  },
  cancelText: {
    ...type.button,
    color: colors.textSecondary,
    textAlign: 'center'
  },
  confirmText: {
    ...type.button,
    color: colors.bgBase,
    textAlign: 'center'
  },
  // The desktop's destructive-foreground: dark ink on dark's light red, white on light's.
  destructiveText: {
    ...type.button,
    color: colors.onStatusRed,
    textAlign: 'center'
  }
}))

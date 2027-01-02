import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { View, Text, type HostInstance } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { spacing, radii, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { ReadFirst } from '../bottom-drawer/ReadFirst'
import { useHoldTaps, useReadBeforePress } from '../bottom-drawer/second-tap-guard'
import { glassFillEdge } from '../glass/glass-surface'
import { MobilePendingButton } from '../controls/MobilePendingButton'
import { useTapAfterFlick } from '../list/use-tap-after-flick'
import { AlertCard } from './AlertCard'

type ContentProps = {
  /** Above a centred title, e.g. a security confirm's shield tile. */
  media?: ReactNode
  title: string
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
  onAfterClose?: () => void
}

export function ConfirmModal({ visible, dismissible, onAfterClose, ...content }: Props) {
  return (
    <AlertCard
      visible={visible}
      onClose={content.onCancel}
      onAfterClose={onAfterClose}
      dismissible={dismissible}
    >
      <ConfirmContent {...content} />
    </AlertCard>
  )
}

export function ConfirmContent({
  media,
  title,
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
  const cancelText = cancelLabel ?? t('common.cancel', 'Cancel')
  const confirmText = confirmLabel ?? t('common.confirm', 'Confirm')
  const [crowded, setStacked] = useState(false)
  const stacked = crowded && cancelLabel !== null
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
      <ReadFirst
        key={[title, message, confirmLabel].flat().join('\n')}
        style={[styles.buttons, stacked && styles.stacked]}
      >
        {cancelLabel === null ? null : (
          <AnswersRuler cancel={cancelText} confirm={confirmText} onCrowdedChange={setStacked} />
        )}
        {cancelLabel === null ? null : (
          <MobilePendingButton
            label={cancelText}
            numberOfLines={0}
            disabled={confirmInSheet?.busy}
            {...cancel}
            spinnerColor={colors.textPrimary}
            style={[styles.button, stacked && styles.stackedButton, styles.quietButton]}
            labelStyle={styles.quietText}
          />
        )}
        <MobilePendingButton
          label={confirmText}
          numberOfLines={0}
          pending={confirmInSheet?.busy}
          disabled={confirmInSheet?.ready === false}
          {...confirm}
          spinnerColor={destructive ? colors.statusRed : colors.onAccent}
          style={[
            styles.button,
            stacked && styles.stackedButton,
            destructive ? styles.quietButton : styles.confirmButton
          ]}
          labelStyle={destructive ? styles.destructiveText : styles.confirmText}
        />
      </ReadFirst>
    </>
  )
}

/** Hidden copies at their natural width, which find out whether both answers fit side by side on one line. */
function AnswersRuler({
  cancel,
  confirm,
  onCrowdedChange
}: {
  cancel: string
  confirm: string
  onCrowdedChange: (crowded: boolean) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const row = useRef<HostInstance>(null)
  const widest = useRef<HostInstance>(null)
  const measure = () => {
    const width = (ref: typeof row) => ref.current?.getBoundingClientRect?.().width ?? 0
    const available = width(row)
    if (available > 0) {
      onCrowdedChange(2 * width(widest) > available)
    }
  }
  // Before the first paint; onLayout follows later width and text size changes.
  useLayoutEffect(measure, [cancel, confirm])
  return (
    <View ref={row} style={styles.ruler} pointerEvents="none" aria-hidden onLayout={measure}>
      <View ref={widest} style={styles.rulerLabels} onLayout={measure}>
        <Text style={styles.quietText} numberOfLines={1}>
          {cancel}
        </Text>
        <Text style={styles.confirmText} numberOfLines={1}>
          {confirm}
        </Text>
      </View>
    </View>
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

const stylesSheet = themedStyleSheet((colors, scheme) => ({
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
  // As iOS stacks an alert's answers: the action on top, Cancel under it.
  stacked: { flexDirection: 'column-reverse' },
  stackedButton: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' },
  ruler: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 0,
    flexDirection: 'row',
    overflow: 'hidden',
    opacity: 0
  },
  // A button's own padding, and half of the gap between the two.
  rulerLabels: { flexShrink: 0, paddingHorizontal: spacing.md + spacing.sm / 2 },
  button: {
    flex: 1,
    minHeight: 48,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.button,
    alignItems: 'center',
    justifyContent: 'center'
  },
  quietButton: { backgroundColor: colors.translucentFill },
  confirmButton: { backgroundColor: colors.accentBlue, ...glassFillEdge(scheme) },
  quietText: { ...type.button, fontWeight: '500', color: colors.textPrimary, textAlign: 'center' },
  confirmText: { ...type.button, color: colors.onAccent, textAlign: 'center' },
  // As iOS draws a destructive answer: red words on the quiet fill.
  destructiveText: { ...type.button, color: colors.statusRed, textAlign: 'center' }
}))

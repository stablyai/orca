import { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import type { AgentSessionRewindCheckpointAvailability } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindConfirmAnswer } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { ReadFirst } from '../../../../components/bottom-drawer/ReadFirst'
import { useReadBeforePress } from '../../../../components/bottom-drawer/second-tap-guard'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { MobileSwitch } from '../../../../components/controls/MobileSwitch'
import { ConfirmModal } from '../../../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../../../../platform/haptics/haptics'
import { radii, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { sayMobileNativeChatRewindCheckpointUnavailable } from '../../history/mobile-native-chat-rewind-copy'
import type { MobileNativeChatRewindDialogState } from './use-mobile-native-chat-rewind-dialog'

/** Desktop's Rewind confirmation, or why Rewind can't run right now. */
export function MobileNativeChatRewindDialog({
  dialog,
  onClose
}: {
  dialog: MobileNativeChatRewindDialogState
  onClose: (answer: AgentSessionRewindConfirmAnswer) => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  if (dialog.kind === 'notice') {
    return (
      <ConfirmModal
        visible
        title={t('chat.messageActionsSheet.rewind', 'Rewind to here')}
        message={dialog.message}
        confirmLabel={t('common.ok', 'OK')}
        cancelLabel={null}
        onConfirm={() => onClose({ confirmed: false })}
        onCancel={() => onClose({ confirmed: false })}
      />
    )
  }
  if (dialog.kind === 'confirm') {
    return (
      <ConfirmModal
        visible
        destructive
        title={t('chat.rewind.title', 'Rewind to here?')}
        message={t(
          'chat.rewind.confirmation',
          'Discard this message and everything after it? The message returns to the composer so you can edit and resend it. File changes on disk are kept.'
        )}
        confirmLabel={t('chat.rewind.confirm', 'Rewind')}
        onConfirm={() => onClose({ confirmed: true })}
        onCancel={() => onClose({ confirmed: false })}
      />
    )
  }
  return <MobileNativeChatFileRewindSheet availability={dialog.availability} onClose={onClose} />
}

function MobileNativeChatFileRewindSheet({
  availability,
  onClose
}: {
  availability: 'checking' | AgentSessionRewindCheckpointAvailability
  onClose: (answer: AgentSessionRewindConfirmAnswer) => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const [restoreFiles, setRestoreFiles] = useState(true)
  const isChecking = availability === 'checking'
  const canRestoreFiles = !isChecking && availability.canRestoreFiles
  const willRestoreFiles = canRestoreFiles && restoreFiles
  // The check can finish under the finger, and then the button does more.
  const wasRead = useReadBeforePress(`${isChecking}:${willRestoreFiles}`)
  const toggleLabel = t('chat.rewind.restoreFilesLabel', 'Also rewind workspace files')
  const toggleNote = isChecking
    ? t('chat.rewind.checkingSnapshot', 'Checking file snapshot...')
    : canRestoreFiles
      ? t(
          'chat.rewind.restoreFilesDescription',
          'Undoes both agent and manual file edits made since this turn.'
        )
      : sayMobileNativeChatRewindCheckpointUnavailable(availability.reason, t)

  return (
    <BottomDrawer visible onClose={() => onClose({ confirmed: false })}>
      <View style={styles.content}>
        <Text style={styles.title} accessibilityRole="header">
          {t('chat.rewind.title', 'Rewind to here?')}
        </Text>
        <Text style={styles.message}>
          {t(
            'chat.rewind.confirmationBase',
            'Discard this message and everything after it. The message returns to the composer so you can edit and resend it.'
          )}
        </Text>
        <View style={[styles.toggleRow, !canRestoreFiles && styles.toggleRowDisabled]}>
          <View style={styles.toggleCopy}>
            <Text style={styles.toggleTitle}>{toggleLabel}</Text>
            <Text style={styles.toggleNote}>{toggleNote}</Text>
          </View>
          <MobileSwitch
            value={willRestoreFiles}
            onValueChange={setRestoreFiles}
            disabled={!canRestoreFiles}
            accessibilityLabel={toggleLabel}
          />
        </View>
      </View>
      <ReadFirst style={styles.actions}>
        <MobilePendingButton
          label={
            willRestoreFiles
              ? t('chat.rewind.confirmWithFiles', 'Rewind chat & files')
              : t('chat.rewind.confirm', 'Rewind')
          }
          disabled={isChecking}
          onPress={() => {
            if (!wasRead()) {
              return
            }
            triggerMediumImpact()
            onClose({ confirmed: true, restoreFiles: willRestoreFiles })
          }}
          spinnerColor={colors.bgBase}
          style={[
            styles.button,
            willRestoreFiles ? styles.destructiveButton : styles.primaryButton
          ]}
          labelStyle={willRestoreFiles ? styles.destructiveText : styles.primaryText}
        />
        <MobilePendingButton
          label={t('common.cancel', 'Cancel')}
          onPress={() => onClose({ confirmed: false })}
          spinnerColor={colors.textSecondary}
          style={[styles.button, styles.cancelButton]}
          labelStyle={styles.cancelText}
        />
      </ReadFirst>
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  content: {
    paddingBottom: spacing.lg,
    paddingHorizontal: spacing.lg
  },
  title: {
    ...type.navTitle,
    color: colors.textPrimary
  },
  message: {
    ...type.footnote,
    color: colors.textSecondary,
    marginTop: spacing.xs
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderRadius: radii.control,
    backgroundColor: colors.sheetGroup,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  toggleRowDisabled: {
    opacity: 0.6
  },
  toggleCopy: {
    flex: 1
  },
  toggleTitle: {
    ...type.button,
    color: colors.textPrimary
  },
  toggleNote: {
    ...type.footnote,
    color: colors.textSecondary,
    marginTop: 2
  },
  actions: {
    gap: spacing.sm
  },
  button: {
    minHeight: 48,
    paddingVertical: spacing.sm + 2,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center'
  },
  primaryButton: {
    backgroundColor: colors.textPrimary
  },
  destructiveButton: {
    backgroundColor: colors.statusRed
  },
  cancelButton: {
    backgroundColor: colors.sheetGroup
  },
  primaryText: {
    ...type.button,
    color: colors.bgBase
  },
  destructiveText: {
    ...type.button,
    color: colors.onStatusRed
  },
  cancelText: {
    ...type.button,
    color: colors.textSecondary
  }
}))

import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { AgentSessionRewindCheckpointAvailability } from '../../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindConfirmAnswer } from '../../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { MobileSwitch } from '../../../../components/controls/MobileSwitch'
import { ConfirmModal } from '../../../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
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
  const [restoreFiles, setRestoreFiles] = useState(true)
  const isChecking = availability === 'checking'
  const canRestoreFiles = !isChecking && availability.canRestoreFiles
  const willRestoreFiles = canRestoreFiles && restoreFiles
  const toggleLabel = t(
    'chat.rewind.restoreFilesLabel',
    'Also rewind files in this chat’s starting folder'
  )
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
        <Text style={styles.title}>{t('chat.rewind.title', 'Rewind to here?')}</Text>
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
      <View style={styles.actions}>
        <Pressable
          disabled={isChecking}
          style={({ pressed }) => [
            styles.button,
            willRestoreFiles ? styles.destructiveButton : styles.primaryButton,
            isChecking && styles.disabled,
            pressed && !isChecking && styles.pressed
          ]}
          onPress={() => onClose({ confirmed: true, restoreFiles: willRestoreFiles })}
        >
          <Text style={willRestoreFiles ? styles.destructiveText : styles.primaryText}>
            {willRestoreFiles
              ? t('chat.rewind.confirmWithFiles', 'Rewind chat & files')
              : t('chat.rewind.confirm', 'Rewind')}
          </Text>
        </Pressable>
        <Pressable
          style={({ pressed }) => [styles.button, styles.cancelButton, pressed && styles.pressed]}
          onPress={() => onClose({ confirmed: false })}
        >
          <Text style={styles.cancelText}>{t('common.cancel', 'Cancel')}</Text>
        </Pressable>
      </View>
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
    paddingVertical: spacing.sm + 2,
    borderRadius: radii.control,
    alignItems: 'center'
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
  disabled: {
    opacity: 0.45
  },
  pressed: {
    opacity: 0.7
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

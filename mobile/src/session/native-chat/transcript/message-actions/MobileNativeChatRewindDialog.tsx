import { Pressable, Text, View } from 'react-native'
import type { AgentSessionRewindConfirmAnswer } from '../../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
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
  const styles = useThemedStyles(stylesSheet)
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
  const canRestoreFiles = dialog.availability !== 'checking' && dialog.availability.canRestoreFiles
  const unavailableNote =
    dialog.availability !== 'checking' && !dialog.availability.canRestoreFiles
      ? sayMobileNativeChatRewindCheckpointUnavailable(dialog.availability.reason, t)
      : null
  return (
    <BottomDrawer visible onClose={() => onClose({ confirmed: false })}>
      <View style={styles.content}>
        <Text style={styles.title}>{t('chat.rewind.title', 'Rewind to here?')}</Text>
        <Text style={styles.message}>
          {canRestoreFiles
            ? t(
                'chat.rewind.confirmationWithFiles',
                'Discard this message and everything after it? The message returns to the composer so you can edit and resend it. "Rewind files too" also undoes your own file edits made since then.'
              )
            : t(
                'chat.rewind.confirmationBase',
                'Discard this message and everything after it? The message returns to the composer so you can edit and resend it.'
              )}
        </Text>
        {unavailableNote ? <Text style={styles.note}>{unavailableNote}</Text> : null}
      </View>
      <View style={styles.actions}>
        <Pressable
          style={({ pressed }) => [styles.button, styles.primaryButton, pressed && styles.pressed]}
          onPress={() => onClose({ confirmed: true, restoreFiles: false })}
        >
          <Text style={styles.primaryText}>
            {t('chat.rewind.confirmChatOnly', 'Rewind chat only')}
          </Text>
        </Pressable>
        <Pressable
          disabled={!canRestoreFiles}
          style={({ pressed }) => [
            styles.button,
            styles.destructiveButton,
            !canRestoreFiles && styles.disabled,
            pressed && canRestoreFiles && styles.pressed
          ]}
          onPress={() => onClose({ confirmed: true, restoreFiles: true })}
        >
          <Text style={styles.destructiveText}>
            {t('chat.rewind.confirmWithFiles', 'Rewind files too')}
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
  note: {
    ...type.footnote,
    color: colors.textSecondary,
    marginTop: spacing.sm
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

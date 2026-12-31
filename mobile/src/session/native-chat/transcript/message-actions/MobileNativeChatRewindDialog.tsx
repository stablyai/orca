import { useState } from 'react'
import { Text, View } from 'react-native'
import type { AgentSessionRewindCheckpointAvailability } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindConfirmAnswer } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import { MobileSwitch } from '../../../../components/controls/MobileSwitch'
import { ConfirmModal } from '../../../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, type } from '../../../../theme/mobile-theme'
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
    <ConfirmModal
      visible
      destructive
      title={t('chat.rewind.title', 'Rewind to here?')}
      message={t(
        'chat.rewind.confirmationBase',
        'Discard this message and everything after it. The message returns to the composer so you can edit and resend it.'
      )}
      details={
        <View style={styles.toggleRow}>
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
      }
      confirmInSheet={{ ready: !isChecking, busy: false }}
      confirmLabel={
        willRestoreFiles
          ? t('chat.rewind.confirmWithFiles', 'Rewind chat & files')
          : t('chat.rewind.confirm', 'Rewind')
      }
      onConfirm={() => onClose({ confirmed: true, restoreFiles: willRestoreFiles })}
      onCancel={() => onClose({ confirmed: false })}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.lg,
    paddingHorizontal: spacing.lg
  },
  toggleCopy: { flex: 1 },
  toggleTitle: { ...type.rowTitle, color: colors.textPrimary },
  toggleNote: { ...type.footnote, color: colors.textSecondary, marginTop: 2 }
}))

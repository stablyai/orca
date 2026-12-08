import { useState } from 'react'
import type { AgentSessionRewindCheckpointAvailability } from '../../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindConfirmAnswer } from '../../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { ConfirmModal } from '../../../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { Button } from '../../../../ui/components/Button'
import { Dialog } from '../../../../ui/components/Dialog'
import { ListRow } from '../../../../ui/components/ListRow'
import { ListSection } from '../../../../ui/components/ListSection'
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
      <Dialog
        visible
        destructive
        title={t('chat.rewind.title', 'Rewind to here?')}
        message={t(
          'chat.rewind.confirmation',
          'Discard this message and everything after it? The message returns to the composer so you can edit and resend it. File changes on disk are kept.'
        )}
        cancelLabel={t('common.cancel', 'Cancel')}
        confirmLabel={t('chat.rewind.confirm', 'Rewind')}
        onConfirm={() => onClose({ confirmed: true })}
        // Runs after Confirm too; the dialog's answer is already settled by then.
        onClose={() => onClose({ confirmed: false })}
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
    <BottomDrawer visible onClose={() => onClose({ confirmed: false })}>
      <View className="gap-1 px-4 pb-4">
        <Text variant="headline">{t('chat.rewind.title', 'Rewind to here?')}</Text>
        <Text variant="footnote" tone="muted">
          {t(
            'chat.rewind.confirmationBase',
            'Discard this message and everything after it. The message returns to the composer so you can edit and resend it.'
          )}
        </Text>
      </View>
      <ListSection className="px-4 pb-4">
        <ListRow
          title={toggleLabel}
          subtitle={toggleNote}
          subtitleLines={2}
          disabled={!canRestoreFiles}
          toggle={{
            value: willRestoreFiles,
            onValueChange: setRestoreFiles,
            disabled: !canRestoreFiles,
            accessibilityLabel: toggleLabel
          }}
        />
      </ListSection>
      <View className="gap-2">
        <Button
          size="lg"
          variant={willRestoreFiles ? 'destructive' : 'primary'}
          disabled={isChecking}
          label={
            willRestoreFiles
              ? t('chat.rewind.confirmWithFiles', 'Rewind chat & files')
              : t('chat.rewind.confirm', 'Rewind')
          }
          onPress={() => onClose({ confirmed: true, restoreFiles: willRestoreFiles })}
        />
        <Button
          size="lg"
          variant="secondary"
          label={t('common.cancel', 'Cancel')}
          onPress={() => onClose({ confirmed: false })}
        />
      </View>
    </BottomDrawer>
  )
}

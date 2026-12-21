import { useState } from 'react'
import { View } from 'react-native'
import type { AccountDeletionPreview } from '../../../../src/shared/orca-profiles/account-deletion'
import { TextField } from '../../components/composer-input/TextField'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { deletionBlocker } from './account-deletion-messages'

const normalized = (email: string) => email.trim().toLowerCase()

/** Asks for the account's email before it deletes, or says what stops the deletion. */
export function AccountDeleteSheet(props: {
  visible: boolean
  preview: AccountDeletionPreview
  onDelete: (email: string) => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const { visible, preview, onClose } = props
  const [typed, setTyped] = useState('')
  if (preview.blocked) {
    return (
      <ConfirmModal
        visible={visible}
        {...deletionBlocker(preview, t)}
        confirmLabel={t('common.ok', 'OK')}
        cancelLabel={null}
        onCancel={onClose}
      />
    )
  }
  const label = t('account.delete.confirmEmail', 'Type your email to confirm')
  return (
    <ConfirmModal
      visible={visible}
      title={t('account.delete.title', 'Delete your Orca account?')}
      message={t(
        'account.delete.message',
        'This permanently deletes {{email}} and its cloud data. Projects and files on your computers stay.',
        { email: preview.email }
      )}
      details={
        <View style={{ marginTop: spacing.lg }}>
          <TextField
            value={typed}
            onChangeText={setTyped}
            placeholder={label}
            accessibilityLabel={label}
            inputMode="email"
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>
      }
      confirmLabel={t('account.delete.action', 'Delete account')}
      confirmDisabled={normalized(typed) !== normalized(preview.email)}
      destructive
      onConfirm={() => props.onDelete(typed.trim())}
      onCancel={() => {
        // Typed again each time, so a second visit can't delete with one tap.
        setTyped('')
        onClose()
      }}
    />
  )
}

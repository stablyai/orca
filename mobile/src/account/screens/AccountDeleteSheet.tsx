import { useState } from 'react'
import { View } from 'react-native'
import {
  trimTypedEmail,
  typedEmailMatchesAccount
} from '../../../../src/shared/orca-profiles/account-deletion'
import { KeyedBottomDrawer } from '../../components/bottom-drawer/keyed-bottom-drawer'
import { TextField } from '../../components/composer-input/TextField'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { AccountError } from './AccountError'
import type { AccountNotice } from './account-deletion-messages'

export type AccountDeletionStep = {
  email: string
  /** Something to read and close, in place of the question. */
  notice?: AccountNotice
  /** Why the last try failed, with the question still open to try again. */
  problem?: string
}

/** Asks for the account's email before it deletes, or says what stops the deletion. */
export function AccountDeleteSheet({
  step,
  busy,
  onDelete,
  onClose
}: {
  step: AccountDeletionStep | null
  busy: boolean
  onDelete: (email: string) => void
  onClose: () => void
}) {
  return (
    <KeyedBottomDrawer sheet={step} sheetKey={() => 'delete'} dismissible={!busy} onClose={onClose}>
      {(shown) =>
        shown.notice ? (
          <DeletionNotice notice={shown.notice} onClose={onClose} />
        ) : (
          <DeletionQuestion step={shown} busy={busy} onDelete={onDelete} onClose={onClose} />
        )
      }
    </KeyedBottomDrawer>
  )
}

function DeletionNotice({ notice, onClose }: { notice: AccountNotice; onClose: () => void }) {
  const t = useMobileTranslation()
  return (
    <ConfirmContent
      {...notice}
      confirmLabel={t('common.ok', 'OK')}
      cancelLabel={null}
      onCancel={onClose}
    />
  )
}

function DeletionQuestion({
  step: { email, problem },
  busy,
  onDelete,
  onClose
}: {
  step: AccountDeletionStep
  busy: boolean
  onDelete: (email: string) => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  // Kept with the open sheet only, so a second visit can't delete with one tap.
  const [typed, setTyped] = useState('')
  const label = t('account.delete.confirmEmail', 'Type your email to confirm')
  return (
    <ConfirmContent
      title={t('account.delete.title', 'Delete your Orca account?')}
      message={t(
        'account.delete.message',
        'This permanently deletes {{email}} and its cloud data. Projects and files on your computers stay.',
        { email }
      )}
      details={
        <View style={{ marginTop: spacing.lg }}>
          <TextField
            value={typed}
            onChangeText={setTyped}
            editable={!busy}
            placeholder={label}
            accessibilityLabel={label}
            inputMode="email"
            autoCapitalize="none"
            autoCorrect={false}
          />
          {problem ? <AccountError message={problem} /> : null}
        </View>
      }
      confirmLabel={t('account.delete.action', 'Delete account')}
      confirmInSheet={{ ready: typedEmailMatchesAccount(typed, email), busy }}
      destructive
      onConfirm={() => onDelete(trimTypedEmail(typed))}
      onCancel={onClose}
    />
  )
}

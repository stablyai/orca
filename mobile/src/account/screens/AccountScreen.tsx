import { useState } from 'react'
import { ActivityIndicator, Alert, useWindowDimensions } from 'react-native'
import { useRouter } from 'expo-router'
import type { AccountDeletionPreview } from '../../../../src/shared/orca-profiles/account-deletion'
import { ListRow } from '../../components/list/ListGroup'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsScreen, SettingsSection } from '../../settings/settings-screen-frame'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { phoneAccount, usePhoneAccountState } from '../phone-account'
import { AccountDeleteSheet } from './AccountDeleteSheet'
import { deletionProblem } from './account-deletion-messages'
import { useLeaveForHome } from './use-leave-for-home'

function report(problem: ReturnType<typeof deletionProblem>): void {
  if (problem) {
    Alert.alert(problem.title, problem.message)
  }
}

export function AccountScreen() {
  const t = useMobileTranslation()
  const router = useRouter()
  const colors = useMobileColors()
  const largeText = useWindowDimensions().fontScale > 1.3
  const account = usePhoneAccountState()?.account
  const [busy, setBusy] = useState<'sign-out' | 'delete' | null>(null)
  const [sheet, setSheet] = useState<'sign-out' | 'delete' | null>(null)
  const [preview, setPreview] = useState<AccountDeletionPreview | null>(null)
  useLeaveForHome(!account)
  if (!account) {
    return null
  }

  const run = async (row: 'sign-out' | 'delete', work: () => Promise<void>) => {
    setBusy(row)
    await work()
    setBusy(null)
  }
  const askToDelete = async () => {
    const result = await phoneAccount.previewDeletion()
    if (result.status === 'ok') {
      setPreview(result.preview)
      setSheet('delete')
    }
    report(deletionProblem(result, t))
  }
  const startDeletion = async (email: string) => {
    const result = await phoneAccount.startDeletion(email)
    if (result.status === 'blocked') {
      return askToDelete()
    }
    return report(deletionProblem(result, t))
  }
  const spinner = <ActivityIndicator size="small" color={colors.textSecondary} />

  return (
    <SettingsScreen
      title={t('account.title', 'Account')}
      onBack={() => router.back()}
      overlays={
        <>
          <ConfirmModal
            visible={sheet === 'sign-out'}
            title={t('account.signOut.title', 'Sign out of Orca?')}
            message={t(
              'account.signOut.message',
              'Computers you paired with a QR code stay on this phone.'
            )}
            confirmLabel={t('account.signOut.action', 'Sign out')}
            onConfirm={() => void run('sign-out', phoneAccount.signOut)}
            onCancel={() => setSheet(null)}
          />
          {preview ? (
            <AccountDeleteSheet
              visible={sheet === 'delete'}
              preview={preview}
              onDelete={(email) => void run('delete', () => startDeletion(email))}
              onClose={() => setSheet(null)}
            />
          ) : null}
        </>
      }
    >
      <SettingsSection first>
        <ListRow
          title={t('account.signedInAs', 'Signed in as')}
          value={largeText ? undefined : account.email}
          subtitle={largeText ? account.email : undefined}
        />
      </SettingsSection>
      <SettingsSection>
        <ListRow
          title={t('account.signOut.action', 'Sign out')}
          accessory={busy === 'sign-out' ? spinner : undefined}
          busy={busy === 'sign-out'}
          disabled={busy === 'delete'}
          onPress={() => setSheet('sign-out')}
        />
      </SettingsSection>
      <SettingsSection>
        <ListRow
          title={t('account.delete.action', 'Delete account')}
          destructive
          accessory={busy === 'delete' ? spinner : undefined}
          busy={busy === 'delete'}
          disabled={busy === 'sign-out'}
          onPress={() => void run('delete', askToDelete)}
        />
      </SettingsSection>
    </SettingsScreen>
  )
}

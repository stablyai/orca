import { useState } from 'react'
import { ActivityIndicator, useWindowDimensions } from 'react-native'
import { useRouter } from 'expo-router'
import { ListRow } from '../../components/list/ListGroup'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsScreen, SettingsSection } from '../../settings/settings-screen-frame'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useSignInKey } from '../computers/use-account-computers'
import { accountOn, phoneAccount, usePhoneAccountState } from '../phone-account'
import { AccountDeleteSheet, type AccountDeletionStep } from './AccountDeleteSheet'
import { deletionBlocker, deletionCheckFailed, deletionDoubt } from './account-deletion-messages'
import { useLeaveForHome } from './use-leave-for-home'

type Deletion = AccountDeletionStep & {
  /** The sign-in it was asked for, as an account can be signed in again. */
  of: string | null | undefined
  started?: boolean
}

export function AccountScreen() {
  const t = useMobileTranslation()
  const router = useRouter()
  const colors = useMobileColors()
  const largeText = useWindowDimensions().fontScale > 1.3
  const state = usePhoneAccountState()
  const account = accountOn(state)?.account
  const signIn = useSignInKey()
  const [busy, setBusy] = useState<'sign-out' | 'delete' | null>(null)
  const [askingSignOut, setAskingSignOut] = useState(false)
  const [asked, setDeletion] = useState<Deletion | null>(null)
  // Only for the sign-in it was asked for. A deletion signs the phone out before its sheet has said how it went.
  const stays = account ? signIn === asked?.of : asked?.started
  const deletion = stays ? asked : null
  const email = account?.email ?? deletion?.email
  useLeaveForHome(!email && state !== 'unknown')
  if (!email) {
    return null
  }

  const run = async (row: 'sign-out' | 'delete', work: () => Promise<void>) => {
    setBusy(row)
    try {
      await work()
    } finally {
      setBusy(null)
    }
  }
  const askToDelete = async () => {
    const result = await phoneAccount
      .previewDeletion()
      .catch((error) => ({ status: 'failed' as const, error: String(error) }))
    if (result.status !== 'ok') {
      const doubt =
        result.status === 'failed' && deletionDoubt({ ...result, errorCode: result.error }, t)
      return setDeletion({ of: signIn, email, notice: doubt || deletionCheckFailed(t) })
    }
    const { preview } = result
    setDeletion({
      of: signIn,
      email: preview.email,
      notice: preview.blocked ? deletionBlocker(preview, t) : undefined
    })
  }
  const startDeletion = async (typed: string) => {
    // The email may have changed on the web since the sign-in; the question keeps the one it asked for.
    const step = { of: signIn, email: asked?.email ?? email }
    setDeletion(step)
    // A call that breaks off may still have reached the service.
    const result = await phoneAccount
      .startDeletion(typed, () => setDeletion({ ...step, started: true }))
      .catch((error) => ({ status: 'failed' as const, error: String(error) }))
    if (result.status === 'blocked') {
      return askToDelete()
    }
    if (result.status === 'deleting') {
      return setDeletion(null)
    }
    const notice = deletionDoubt(result, t)
    return setDeletion(
      notice
        ? { ...step, notice, started: result.status !== 'failed' }
        : {
            ...step,
            problem: t(
              'account.delete.failed',
              'Couldn’t delete your account. Nothing was changed. Try again, or email help@stably.ai.'
            )
          }
    )
  }
  const spinner = <ActivityIndicator size="small" color={colors.textSecondary} />

  return (
    <SettingsScreen
      title={t('account.title', 'Account')}
      onBack={() => router.back()}
      overlays={
        <>
          <ConfirmModal
            visible={askingSignOut}
            title={t('account.signOut.title', 'Sign out of Orca?')}
            message={t(
              'account.signOut.message',
              'Computers you paired with a QR code stay on this phone.'
            )}
            confirmLabel={t('account.signOut.action', 'Sign out')}
            onConfirm={() =>
              void run('sign-out', () => phoneAccount.signOut().catch(() => undefined))
            }
            onCancel={() => setAskingSignOut(false)}
          />
          <AccountDeleteSheet
            step={deletion}
            busy={busy === 'delete'}
            onDelete={(typed) => void run('delete', () => startDeletion(typed))}
            onClose={() => setDeletion(null)}
          />
        </>
      }
    >
      <SettingsSection first>
        <ListRow
          title={t('account.signedInAs', 'Signed in as')}
          value={largeText ? undefined : email}
          subtitle={largeText ? email : undefined}
        />
      </SettingsSection>
      <SettingsSection>
        <ListRow
          title={t('account.signOut.action', 'Sign out')}
          accessory={busy === 'sign-out' ? spinner : undefined}
          busy={busy === 'sign-out'}
          disabled={busy === 'delete'}
          onPress={() => setAskingSignOut(true)}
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

// @protected-copy scope=file
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  typedEmailMatchesAccount,
  type AccountDeletionPreview
} from '#shared/orca-profiles/account-deletion'
import type { OrcaProfileAuthStatus } from '#shared/orca-profiles/orca-profiles'
import { openCloudConsoleHome } from '@/components/settings/accounts/orca/OrcaConsoleRow'
import type {
  AccountDeletionPreviewErrorReason,
  AccountDeletionSubmitFailure
} from '@/components/settings/advanced/account-deletion/DeleteAccountErrorNotices'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

export type AccountDeletionPhase =
  | { kind: 'loading' }
  | { kind: 'blocked'; preview: AccountDeletionPreview }
  | { kind: 'ready'; preview: AccountDeletionPreview }
  | { kind: 'preview-error'; reason: AccountDeletionPreviewErrorReason }

function signOutOutcomeText(
  auth: OrcaProfileAuthStatus | undefined,
  deletedUserId: string,
  t: Translate
): string | undefined {
  if (auth && auth.state !== 'connected') {
    return t('settings.deleteAccount.toast.description', 'You’re signed out.')
  }
  // Another account has taken its place and stays signed in.
  if (auth?.cloud && auth.cloud.userId !== deletedUserId) {
    return undefined
  }
  return t(
    'settings.deleteAccount.toast.descriptionSignOutFailed',
    'Sign out manually to clear this device.'
  )
}

function submitFailureFor(errorCode: string | undefined): AccountDeletionSubmitFailure {
  switch (errorCode) {
    case 'unknown_outcome':
      return 'unknown-outcome'
    case 'already_frozen':
      return 'already-frozen'
    case 'rate_limited':
      return 'rate-limited'
    case undefined:
    default:
      return 'before-freeze'
  }
}

/** Checks whether the account may be deleted, deletes it, and signs out afterwards. */
export function useAccountDeletion(
  onClose: () => void,
  consoleOrigin: NonNullable<OrcaProfileAuthStatus['capabilities']>['consoleOrigin']
): {
  phase: AccountDeletionPhase
  typedEmail: string
  setTypedEmail: (typedEmail: string) => void
  submitting: boolean
  submitFailure: AccountDeletionSubmitFailure | null
  deleteLocked: boolean
  canDelete: boolean
  openingTeam: boolean
  checkAccount: () => Promise<void>
  confirmDelete: () => Promise<void>
  openTeam: () => void
  close: () => void
} {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const signOutCurrentOrcaProfile = appStoreActions.signOutCurrentOrcaProfile
  const [phase, setPhase] = useState<AccountDeletionPhase>({ kind: 'loading' })
  const [typedEmail, setTypedEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitFailure, setSubmitFailure] = useState<AccountDeletionSubmitFailure | null>(null)
  const [openingTeam, setOpeningTeam] = useState(false)
  const previewRequestIdRef = useRef(0)
  // After a post-freeze failure, keep the dialog open to read, then sign out on dismiss/unmount.
  const signOutOnDismissRef = useRef<string | null>(null)

  const finishPendingSignOut = useCallback((): void => {
    const expectedUserId = signOutOnDismissRef.current
    if (!expectedUserId) {
      return
    }
    signOutOnDismissRef.current = null
    void signOutCurrentOrcaProfile({ suppressSuccessToast: true, expectedUserId })
  }, [signOutCurrentOrcaProfile])

  useEffect(() => () => finishPendingSignOut(), [finishPendingSignOut])

  const checkAccount = useCallback(async (): Promise<void> => {
    const requestId = ++previewRequestIdRef.current
    setPhase({ kind: 'loading' })
    setSubmitFailure(null)
    try {
      const result = await window.api.orcaProfiles.accountDeletionPreview()
      if (!mountedRef.current || requestId !== previewRequestIdRef.current) {
        return
      }
      if (result.status === 'ok') {
        setPhase(
          result.preview.blocked
            ? { kind: 'blocked', preview: result.preview }
            : { kind: 'ready', preview: result.preview }
        )
        return
      }
      if (result.status === 'rate-limited' || result.status === 'reconnect-required') {
        setPhase({ kind: 'preview-error', reason: result.status })
        return
      }
      setPhase({ kind: 'preview-error', reason: 'failed' })
    } catch {
      if (mountedRef.current && requestId === previewRequestIdRef.current) {
        setPhase({ kind: 'preview-error', reason: 'failed' })
      }
    }
  }, [mountedRef])

  useEffect(() => {
    void checkAccount()
    return () => {
      previewRequestIdRef.current += 1
    }
  }, [checkAccount])

  const close = (): void => {
    if (submitting) {
      return
    }
    finishPendingSignOut()
    onClose()
  }

  const openTeam = (): void => {
    if (openingTeam) {
      return
    }
    setOpeningTeam(true)
    void openCloudConsoleHome(t, consoleOrigin).finally(() => {
      if (mountedRef.current) {
        setOpeningTeam(false)
      }
    })
  }

  const deleteLocked =
    submitFailure === 'after-freeze' ||
    submitFailure === 'unknown-outcome' ||
    submitFailure === 'already-frozen'
  const canDelete =
    phase.kind === 'ready' &&
    !submitting &&
    !deleteLocked &&
    typedEmailMatchesAccount(typedEmail, phase.preview.email)

  const confirmDelete = async (): Promise<void> => {
    if (phase.kind !== 'ready' || submitting || deleteLocked) {
      return
    }
    if (!typedEmailMatchesAccount(typedEmail, phase.preview.email)) {
      return
    }
    setSubmitting(true)
    setSubmitFailure(null)
    try {
      const result = await window.api.orcaProfiles.accountDeletionStart({
        email: typedEmail.trim()
      })
      // Handle terminal outcomes even if the dialog unmounted mid-POST (e.g. session invalidation).
      if (result.status === 'deleting') {
        const signOutResult = await signOutCurrentOrcaProfile({
          suppressSuccessToast: true,
          expectedUserId: result.userId
        })
        if (mountedRef.current) {
          setSubmitting(false)
          onClose()
        }
        toast.success(t('settings.deleteAccount.toast.title', 'Deleting your Orca account'), {
          description: signOutOutcomeText(signOutResult?.auth, result.userId, t)
        })
        return
      }
      if (result.status === 'started_with_problem') {
        if (mountedRef.current) {
          setSubmitting(false)
          setSubmitFailure('after-freeze')
          signOutOnDismissRef.current = result.userId
        } else {
          void signOutCurrentOrcaProfile({
            suppressSuccessToast: true,
            expectedUserId: result.userId
          })
          toast.error(
            t(
              'settings.deleteAccount.error.afterFreezeTitle',
              'Deletion started, but hit a problem'
            ),
            {
              description: t(
                'settings.deleteAccount.error.afterFreezeToast',
                'We’ve been notified. Contact help@stably.ai if you need help.'
              )
            }
          )
        }
        return
      }
      if (!mountedRef.current) {
        return
      }
      setSubmitting(false)
      if (result.status === 'blocked') {
        void checkAccount()
        return
      }
      setSubmitFailure(submitFailureFor(result.errorCode))
    } catch {
      if (mountedRef.current) {
        setSubmitting(false)
        setSubmitFailure('unknown-outcome')
      }
    }
  }

  return {
    phase,
    typedEmail,
    setTypedEmail,
    submitting,
    submitFailure,
    deleteLocked,
    canDelete,
    openingTeam,
    checkAccount,
    confirmDelete,
    openTeam,
    close
  }
}

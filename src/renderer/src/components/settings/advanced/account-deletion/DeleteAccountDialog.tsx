import type React from 'react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Trans } from 'react-i18next'
import { toast } from 'sonner'
import type { AccountDeletionPreview } from '../../../../../../shared/orca-profiles/account-deletion'
import { openCloudConsoleHome } from '@/components/settings/accounts/orca/OrcaConsoleRow'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { useMountedRef } from '@/hooks/useMountedRef'
import { i18n } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  AccountDeletionBlockersBox,
  AccountDeletionCheckingBox
} from './DeleteAccountDialogContent'
import {
  AccountDeletionPreviewErrorNotice,
  AccountDeletionSubmitFailureNotice,
  type AccountDeletionPreviewErrorReason,
  type AccountDeletionSubmitFailure
} from './DeleteAccountErrorNotices'
import { appStoreActions } from '@/store/actions'

type PreviewPhase =
  | { kind: 'loading' }
  | { kind: 'blocked'; preview: AccountDeletionPreview }
  | { kind: 'ready'; preview: AccountDeletionPreview }
  | { kind: 'preview-error'; reason: AccountDeletionPreviewErrorReason }

function emailsMatch(typed: string, accountEmail: string): boolean {
  const normalizedTyped = typed.trim().toLowerCase()
  const normalizedAccount = accountEmail.trim().toLowerCase()
  return normalizedAccount.length > 0 && normalizedTyped === normalizedAccount
}

function previewAnnouncementText(phase: PreviewPhase, t: Translate): string {
  if (phase.kind === 'loading') {
    return t('settings.deleteAccount.checking', 'Checking your account…')
  }
  if (phase.kind === 'blocked') {
    return phase.preview.teams.length > 0
      ? t(
          'settings.deleteAccount.teamBlockedDescription',
          'Self-serve deletion is for accounts that aren’t in a team.'
        )
      : t(
          'settings.deleteAccount.catchAllBlockedDescription',
          'We can’t delete this account automatically.'
        )
  }
  if (phase.kind === 'ready') {
    return t(
      'settings.deleteAccount.readyAnnouncement',
      'Account check finished. Type your email to confirm.'
    )
  }
  return ''
}

function DeleteAccountDialogSession({ onClose }: { onClose: () => void }): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const emailInputId = useId()
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const signOutCurrentOrcaProfile = appStoreActions.signOutCurrentOrcaProfile
  const fallbackEmail = authStatus?.cloud?.email ?? ''
  const consoleOrigin = authStatus?.capabilities?.consoleOrigin

  const [phase, setPhase] = useState<PreviewPhase>({ kind: 'loading' })
  const [typedEmail, setTypedEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitFailure, setSubmitFailure] = useState<AccountDeletionSubmitFailure | null>(null)
  const [openingTeam, setOpeningTeam] = useState(false)
  const previewRequestIdRef = useRef(0)
  // After a post-freeze failure, keep the dialog open to read, then sign out on dismiss/unmount.
  const signOutOnDismissRef = useRef(false)

  const finishPendingSignOut = useCallback((): void => {
    if (!signOutOnDismissRef.current) {
      return
    }
    signOutOnDismissRef.current = false
    void signOutCurrentOrcaProfile({ suppressSuccessToast: true })
  }, [signOutCurrentOrcaProfile])

  useEffect(() => () => finishPendingSignOut(), [finishPendingSignOut])

  const loadPreview = useCallback(async (): Promise<void> => {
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
    void loadPreview()
    return () => {
      previewRequestIdRef.current += 1
    }
  }, [loadPreview])

  const requestClose = (): void => {
    if (submitting) {
      return
    }
    finishPendingSignOut()
    onClose()
  }

  const handleOpenTeam = (): void => {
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

  const activePreview = phase.kind === 'ready' || phase.kind === 'blocked' ? phase.preview : null
  const displayEmail = activePreview?.email || fallbackEmail
  const isPostFreezeFailure = submitFailure === 'after-freeze'
  const isUnknownOutcome = submitFailure === 'unknown-outcome'
  const isAlreadyFrozen = submitFailure === 'already-frozen'
  const deleteLocked = isPostFreezeFailure || isUnknownOutcome || isAlreadyFrozen
  const canDelete =
    phase.kind === 'ready' &&
    !submitting &&
    !deleteLocked &&
    emailsMatch(typedEmail, phase.preview.email)

  const handleConfirmDelete = async (): Promise<void> => {
    if (phase.kind !== 'ready' || submitting || deleteLocked) {
      return
    }
    const confirmedEmail = phase.preview.email
    if (!emailsMatch(typedEmail, confirmedEmail)) {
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
        const signOutResult = await signOutCurrentOrcaProfile({ suppressSuccessToast: true })
        if (mountedRef.current) {
          setSubmitting(false)
          onClose()
        }
        const signedOut = Boolean(signOutResult && signOutResult.auth.state !== 'connected')
        toast.success(t('settings.deleteAccount.toast.title', 'Deleting your Orca account'), {
          description: signedOut
            ? t('settings.deleteAccount.toast.description', 'You’re signed out.')
            : t(
                'settings.deleteAccount.toast.descriptionSignOutFailed',
                'Sign out manually to clear this device.'
              )
        })
        return
      }
      if (result.status === 'started_with_problem') {
        if (mountedRef.current) {
          setSubmitting(false)
          setSubmitFailure('after-freeze')
          signOutOnDismissRef.current = true
        } else {
          void signOutCurrentOrcaProfile({ suppressSuccessToast: true })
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
        void loadPreview()
        return
      }
      if (result.errorCode === 'unknown_outcome') {
        setSubmitFailure('unknown-outcome')
        return
      }
      if (result.errorCode === 'already_frozen') {
        setSubmitFailure('already-frozen')
        return
      }
      setSubmitFailure(result.errorCode === 'rate_limited' ? 'rate-limited' : 'before-freeze')
    } catch {
      if (mountedRef.current) {
        setSubmitting(false)
        setSubmitFailure('unknown-outcome')
      }
    }
  }

  const isTeamBlocked = phase.kind === 'blocked' && phase.preview.teams.length > 0
  const isCatchAllBlocked = phase.kind === 'blocked' && phase.preview.teams.length === 0
  const statusAnnouncement = previewAnnouncementText(phase, t)

  return (
    <Dialog open onOpenChange={(nextOpen) => (!nextOpen ? requestClose() : undefined)}>
      <DialogContent size="form" surface="security" scrollable busy={submitting}>
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {statusAnnouncement}
        </div>
        <DialogHeader>
          <DialogTitle>
            {t('settings.deleteAccount.dialogTitle', 'Delete your Orca account?')}
          </DialogTitle>
          <DialogDescription>
            {isTeamBlocked ? (
              t(
                'settings.deleteAccount.teamBlockedDescription',
                'Self-serve deletion is for accounts that aren’t in a team.'
              )
            ) : isCatchAllBlocked ? (
              t(
                'settings.deleteAccount.catchAllBlockedDescription',
                'We can’t delete this account automatically.'
              )
            ) : displayEmail ? (
              <Trans
                i18n={i18n}
                i18nKey="settings.deleteAccount.dialogDescription"
                defaults="This permanently deletes your Orca account (<email>{{email}}</email>) and its cloud data. You can’t undo it."
                values={{ email: displayEmail }}
                components={{ email: <span className="font-medium text-foreground" /> }}
              />
            ) : (
              t(
                'settings.deleteAccount.dialogDescriptionNoEmail',
                'This permanently deletes your Orca account and its cloud data. You can’t undo it.'
              )
            )}
          </DialogDescription>
        </DialogHeader>

        {authStatus?.state === 'connected' && authStatus.persistence === 'memory-only' ? (
          <p
            role="alert"
            className="rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs leading-snug text-status-warning-text"
          >
            {t(
              'auto.components.settings.orcaAccount.memoryOnlySession',
              'Your Orca sign-in is only kept in memory right now because it could not be saved under OS-backed protection. Before quitting Orca, confirm in Account settings that this warning has cleared — unlocking your OS keychain does not always save it again — or you will need to sign in again.'
            )}
          </p>
        ) : null}

        {phase.kind === 'loading' ? <AccountDeletionCheckingBox /> : null}
        {phase.kind === 'blocked' ? (
          <AccountDeletionBlockersBox
            teams={phase.preview.teams}
            openingTeam={openingTeam}
            onOpenTeam={handleOpenTeam}
          />
        ) : null}
        {phase.kind === 'preview-error' ? (
          <AccountDeletionPreviewErrorNotice reason={phase.reason} />
        ) : null}

        {phase.kind === 'ready' ? (
          <form
            id="orca-delete-account-form"
            className="space-y-3.5"
            onSubmit={(event) => {
              event.preventDefault()
              void handleConfirmDelete()
            }}
          >
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.deleteAccount.localDataStays',
                'Projects and files on this computer stay.'
              )}
            </p>
            <div className="space-y-2">
              <label
                htmlFor={emailInputId}
                className="block text-[13px] leading-[18px] text-muted-foreground"
              >
                <Trans
                  i18n={i18n}
                  i18nKey="settings.deleteAccount.confirmEmailLabel"
                  defaults="Type <email>{{email}}</email> to confirm"
                  values={{ email: phase.preview.email }}
                  components={{ email: <span className="font-medium text-foreground" /> }}
                />
              </label>
              <Input
                id={emailInputId}
                autoComplete="off"
                spellCheck={false}
                autoFocus
                placeholder={phase.preview.email}
                value={typedEmail}
                disabled={submitting || deleteLocked}
                onChange={(event) => setTypedEmail(event.target.value)}
              />
            </div>
            {submitFailure ? <AccountDeletionSubmitFailureNotice failure={submitFailure} /> : null}
          </form>
        ) : null}

        <DialogFooter>
          <DialogCancel>
            {isPostFreezeFailure
              ? t('settings.deleteAccount.close', 'Close')
              : t('settings.deleteAccount.cancel', 'Cancel')}
          </DialogCancel>
          {phase.kind === 'blocked' || isUnknownOutcome ? (
            <Button type="button" variant="outline" size="sm" onClick={() => void loadPreview()}>
              {t('settings.deleteAccount.checkAgain', 'Check again')}
            </Button>
          ) : null}
          {phase.kind === 'preview-error' ? (
            <Button type="button" variant="outline" size="sm" onClick={() => void loadPreview()}>
              {t('settings.deleteAccount.tryAgain', 'Try again')}
            </Button>
          ) : null}
          {phase.kind === 'ready' ? (
            <Button
              type="submit"
              form="orca-delete-account-form"
              variant="destructive"
              size="sm"
              disabled={!canDelete}
              aria-busy={submitting || undefined}
            >
              {submitting ? (
                <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
              ) : null}
              {t('settings.deleteAccount.confirmButton', 'Delete account')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function DeleteAccountDialog({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element | null {
  return open ? <DeleteAccountDialogSession onClose={() => onOpenChange(false)} /> : null
}

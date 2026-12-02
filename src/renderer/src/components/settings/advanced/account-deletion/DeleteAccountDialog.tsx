import type React from 'react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Trans } from 'react-i18next'
import { toast } from 'sonner'
import type { AccountDeletionPreview } from '../../../../../../shared/orca-profiles/account-deletion'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useMountedRef } from '@/hooks/useMountedRef'
import { i18n } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useAppStore } from '@/store/index'
import {
  AccountDeletionBlockersBox,
  AccountDeletionCheckingBox,
  AccountDeletionErrorNotice,
  AccountDeletionSummaryBox,
  SupportEmailLink
} from './DeleteAccountDialogContent'

type PreviewPhase =
  | { kind: 'loading' }
  | { kind: 'blocked'; preview: AccountDeletionPreview }
  | { kind: 'ready'; preview: AccountDeletionPreview }
  | { kind: 'preview-error'; reason: 'rate-limited' | 'reconnect-required' | 'failed' }

type SubmitFailure = 'rate-limited' | 'before-freeze' | 'after-freeze'

function emailsMatch(typed: string, accountEmail: string): boolean {
  const normalizedTyped = typed.trim().toLowerCase()
  const normalizedAccount = accountEmail.trim().toLowerCase()
  return normalizedAccount.length > 0 && normalizedTyped === normalizedAccount
}

async function openBlockingTeamConsole(
  orgId: string,
  consoleOrigin: string | undefined,
  t: Translate
): Promise<void> {
  const openFailed = (): void => {
    toast.error(t('settings.cloudConsole.openFailed', 'Couldn’t open the browser. Try again.'))
  }
  try {
    const result = await window.api.orcaProfiles.openCloudConsole({ section: 'home', orgId })
    if (result.status === 'opened') {
      if (result.ticketError) {
        toast.warning(
          t('settings.cloudConsole.signInFailed', 'Couldn’t sign you in to the console'),
          {
            description: t(
              'settings.cloudConsole.signInFailedDetail',
              'Your browser opened it anyway. Sign in there to continue.'
            )
          }
        )
      }
      return
    }
    if (consoleOrigin && openAppHttpLink(consoleOrigin, { destination: 'system' }) !== 'none') {
      return
    }
    openFailed()
  } catch {
    if (consoleOrigin && openAppHttpLink(consoleOrigin, { destination: 'system' }) !== 'none') {
      return
    }
    openFailed()
  }
}

function PreviewErrorNotice({
  reason
}: {
  reason: 'rate-limited' | 'reconnect-required' | 'failed'
}): React.JSX.Element {
  const t = useTranslate()
  const title =
    reason === 'rate-limited'
      ? t('settings.deleteAccount.error.rateLimitedTitle', 'Too many requests')
      : reason === 'reconnect-required'
        ? t('settings.deleteAccount.error.expiredTitle', 'Your session expired')
        : t('settings.deleteAccount.error.previewTitle', 'Couldn’t check your account')
  const detail =
    reason === 'rate-limited' ? (
      t('settings.deleteAccount.error.rateLimitedDetail', 'Wait a minute and try again.')
    ) : reason === 'reconnect-required' ? (
      t('settings.deleteAccount.error.expiredDetail', 'Sign in again to delete your account.')
    ) : (
      <Trans
        i18n={i18n}
        i18nKey="settings.deleteAccount.error.previewDetail"
        defaults="Try again, or email <mail>help@stably.ai</mail>."
        components={{ mail: <SupportEmailLink /> }}
      />
    )
  return <AccountDeletionErrorNotice title={title} detail={detail} />
}

function SubmitFailureNotice({ failure }: { failure: SubmitFailure }): React.JSX.Element {
  const t = useTranslate()
  if (failure === 'rate-limited') {
    return (
      <AccountDeletionErrorNotice
        title={t('settings.deleteAccount.error.rateLimitedTitle', 'Too many requests')}
        detail={t(
          'settings.deleteAccount.error.startRateLimitedDetail',
          'Nothing was changed. Wait a minute and try again.'
        )}
      />
    )
  }
  if (failure === 'after-freeze') {
    return (
      <AccountDeletionErrorNotice
        title={t(
          'settings.deleteAccount.error.afterFreezeTitle',
          'Deletion started, but something went wrong'
        )}
        detail={
          <Trans
            i18n={i18n}
            i18nKey="settings.deleteAccount.error.afterFreezeDetail"
            defaults="Your account is locked. We’ve been notified and will finish it. Questions: <mail>help@stably.ai</mail>."
            components={{ mail: <SupportEmailLink /> }}
          />
        }
      />
    )
  }
  return (
    <AccountDeletionErrorNotice
      title={t('settings.deleteAccount.error.startTitle', 'Couldn’t start the deletion')}
      detail={
        <Trans
          i18n={i18n}
          i18nKey="settings.deleteAccount.error.startDetail"
          defaults="Nothing was changed. Try again, or email <mail>help@stably.ai</mail>."
          components={{ mail: <SupportEmailLink /> }}
        />
      }
    />
  )
}

function DeleteAccountDialogSession({ onClose }: { onClose: () => void }): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const emailInputId = useId()
  const authStatus = useAppStore((state) => state.orcaProfileAuthStatus)
  const signOutCurrentOrcaProfile = useAppStore((state) => state.signOutCurrentOrcaProfile)
  const fallbackEmail = authStatus?.cloud?.email ?? ''
  const consoleOrigin = authStatus?.capabilities?.consoleOrigin

  const [phase, setPhase] = useState<PreviewPhase>({ kind: 'loading' })
  const [typedEmail, setTypedEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitFailure, setSubmitFailure] = useState<SubmitFailure | null>(null)
  const [openingTeamId, setOpeningTeamId] = useState<string | null>(null)
  const previewRequestIdRef = useRef(0)
  // After a post-freeze failure, keep the dialog open to read, then sign out on dismiss/unmount.
  const signOutOnDismissRef = useRef(false)

  const finishPendingSignOut = useCallback((): void => {
    if (!signOutOnDismissRef.current) {
      return
    }
    signOutOnDismissRef.current = false
    void signOutCurrentOrcaProfile({ silent: true })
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

  const handleOpenTeam = (orgId: string): void => {
    if (openingTeamId) {
      return
    }
    setOpeningTeamId(orgId)
    void openBlockingTeamConsole(orgId, consoleOrigin, t).finally(() => {
      if (mountedRef.current) {
        setOpeningTeamId(null)
      }
    })
  }

  const activePreview = phase.kind === 'ready' || phase.kind === 'blocked' ? phase.preview : null
  const displayEmail = activePreview?.email || fallbackEmail
  const isPostFreezeFailure = submitFailure === 'after-freeze'
  const canDelete =
    phase.kind === 'ready' &&
    !submitting &&
    !isPostFreezeFailure &&
    emailsMatch(typedEmail, phase.preview.email)

  const handleConfirmDelete = async (): Promise<void> => {
    if (phase.kind !== 'ready' || submitting || isPostFreezeFailure) {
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
      if (!mountedRef.current) {
        return
      }
      setSubmitting(false)
      if (result.status === 'cancelled') {
        return
      }
      if (result.status === 'deleting') {
        onClose()
        void signOutCurrentOrcaProfile({ silent: true })
        toast.success(t('settings.deleteAccount.toast.title', 'Deleting your Orca account'), {
          description: t(
            'settings.deleteAccount.toast.description',
            'You’re signed out. We’ve emailed {{email}}. It finishes within a couple of hours.',
            { email: confirmedEmail }
          )
        })
        return
      }
      if (result.status === 'started_with_problem') {
        setSubmitFailure('after-freeze')
        signOutOnDismissRef.current = true
        return
      }
      if (result.status === 'blocked') {
        void loadPreview()
        return
      }
      setSubmitFailure(result.errorCode === 'rate_limited' ? 'rate-limited' : 'before-freeze')
    } catch {
      if (mountedRef.current) {
        setSubmitting(false)
        setSubmitFailure('before-freeze')
      }
    }
  }

  const isTeamBlocked = phase.kind === 'blocked' && phase.preview.teams.length > 0

  return (
    <Dialog open onOpenChange={(nextOpen) => (!nextOpen ? requestClose() : undefined)}>
      <DialogContent surface="security" scrollable busy={submitting} className="sm:max-w-[520px]">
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
            ) : displayEmail ? (
              <Trans
                i18n={i18n}
                i18nKey="settings.deleteAccount.dialogDescription"
                defaults="This permanently deletes <email>{{email}}</email>. You can’t undo it."
                values={{ email: displayEmail }}
                components={{ email: <span className="font-medium text-foreground" /> }}
              />
            ) : (
              t(
                'settings.deleteAccount.dialogDescriptionNoEmail',
                'This permanently deletes your Orca account. You can’t undo it.'
              )
            )}
          </DialogDescription>
        </DialogHeader>

        {phase.kind === 'loading' ? <AccountDeletionCheckingBox /> : null}
        {phase.kind === 'blocked' ? (
          <AccountDeletionBlockersBox
            teams={phase.preview.teams}
            openingTeamId={openingTeamId}
            onOpenTeam={handleOpenTeam}
          />
        ) : null}
        {phase.kind === 'preview-error' ? <PreviewErrorNotice reason={phase.reason} /> : null}

        {phase.kind === 'ready' ? (
          <form
            id="orca-delete-account-form"
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault()
              void handleConfirmDelete()
            }}
          >
            <AccountDeletionSummaryBox deletes={phase.preview.deletes} />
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
                disabled={submitting || isPostFreezeFailure}
                onChange={(event) => setTypedEmail(event.target.value)}
              />
            </div>
            {submitFailure ? <SubmitFailureNotice failure={submitFailure} /> : null}
          </form>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="ghost" disabled={submitting} onClick={requestClose}>
            {isPostFreezeFailure
              ? t('settings.deleteAccount.close', 'Close')
              : t('settings.deleteAccount.cancel', 'Cancel')}
          </Button>
          {phase.kind === 'blocked' ? (
            <Button type="button" variant="outline" onClick={() => void loadPreview()}>
              {t('settings.deleteAccount.checkAgain', 'Check again')}
            </Button>
          ) : null}
          {phase.kind === 'preview-error' ? (
            <Button type="button" variant="outline" onClick={() => void loadPreview()}>
              {t('settings.deleteAccount.tryAgain', 'Try again')}
            </Button>
          ) : null}
          <Button
            type={phase.kind === 'ready' ? 'submit' : 'button'}
            form={phase.kind === 'ready' ? 'orca-delete-account-form' : undefined}
            variant="destructive"
            disabled={!canDelete}
            aria-busy={submitting || undefined}
          >
            {submitting ? (
              <Loader2 aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
            ) : null}
            {t('settings.deleteAccount.confirmButton', 'Delete account')}
          </Button>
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

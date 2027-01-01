import type React from 'react'
import { Loader2 } from 'lucide-react'
import { Trans } from 'react-i18next'
import {
  DELETE_ACCOUNT_FORM_ID,
  DeleteAccountConfirmForm
} from '@/components/settings/advanced/account-deletion/DeleteAccountConfirmForm'
import {
  useAccountDeletion,
  type AccountDeletionPhase
} from '@/components/settings/advanced/account-deletion/use-account-deletion'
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
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { i18n } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  AccountDeletionBlockersBox,
  AccountDeletionCheckingBox
} from './DeleteAccountDialogContent'
import { AccountDeletionPreviewErrorNotice } from './DeleteAccountErrorNotices'

function previewAnnouncementText(phase: AccountDeletionPhase, t: Translate): string {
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

function DeleteAccountDescription({
  phase,
  fallbackEmail
}: {
  phase: AccountDeletionPhase
  fallbackEmail: string
}): React.ReactNode {
  const t = useTranslate()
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
  const email = (phase.kind === 'ready' && phase.preview.email) || fallbackEmail
  return email ? (
    <Trans
      i18n={i18n}
      i18nKey="settings.deleteAccount.dialogDescription"
      defaults="This permanently deletes your Orca account (<email>{{email}}</email>) and its cloud data. You can’t undo it."
      values={{ email }}
      components={{ email: <span className="font-medium text-foreground" /> }}
    />
  ) : (
    t(
      'settings.deleteAccount.dialogDescriptionNoEmail',
      'This permanently deletes your Orca account and its cloud data. You can’t undo it.'
    )
  )
}

function DeleteAccountDialogSession({ onClose }: { onClose: () => void }): React.JSX.Element {
  const t = useTranslate()
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const {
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
  } = useAccountDeletion(onClose, authStatus?.capabilities?.consoleOrigin)
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => typedEmail !== '')

  return (
    <Dialog open onOpenChange={(nextOpen) => (!nextOpen ? close() : undefined)}>
      <DialogContent
        size="form"
        surface="security"
        scrollable
        busy={submitting}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {previewAnnouncementText(phase, t)}
        </div>
        <DialogHeader>
          <DialogTitle>
            {t('settings.deleteAccount.dialogTitle', 'Delete your Orca account?')}
          </DialogTitle>
          <DialogDescription>
            <DeleteAccountDescription
              phase={phase}
              fallbackEmail={authStatus?.cloud?.email ?? ''}
            />
          </DialogDescription>
        </DialogHeader>

        {phase.kind === 'loading' ? <AccountDeletionCheckingBox /> : null}
        {phase.kind === 'blocked' ? (
          <AccountDeletionBlockersBox
            teams={phase.preview.teams}
            openingTeam={openingTeam}
            onOpenTeam={openTeam}
          />
        ) : null}
        {phase.kind === 'preview-error' ? (
          <AccountDeletionPreviewErrorNotice reason={phase.reason} />
        ) : null}

        {phase.kind === 'ready' ? (
          <DeleteAccountConfirmForm
            email={phase.preview.email}
            typedEmail={typedEmail}
            onTypedEmailChange={setTypedEmail}
            disabled={submitting || deleteLocked}
            submitFailure={submitFailure}
            onConfirm={() => void confirmDelete()}
          />
        ) : null}

        <DialogFooter>
          <DialogCancel>
            {submitFailure === 'after-freeze'
              ? t('settings.deleteAccount.close', 'Close')
              : t('settings.deleteAccount.cancel', 'Cancel')}
          </DialogCancel>
          {phase.kind === 'blocked' || submitFailure === 'unknown-outcome' ? (
            <Button type="button" variant="outline" size="sm" onClick={() => void checkAccount()}>
              {t('settings.deleteAccount.checkAgain', 'Check again')}
            </Button>
          ) : null}
          {phase.kind === 'preview-error' ? (
            <Button type="button" variant="outline" size="sm" onClick={() => void checkAccount()}>
              {t('settings.deleteAccount.tryAgain', 'Try again')}
            </Button>
          ) : null}
          {phase.kind === 'ready' ? (
            <Button
              type="submit"
              form={DELETE_ACCOUNT_FORM_ID}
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

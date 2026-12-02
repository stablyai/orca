import type React from 'react'
import { AlertCircle } from 'lucide-react'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

export const ACCOUNT_DELETION_SUPPORT_EMAIL = 'help@stably.ai'
export const ACCOUNT_DELETION_SUPPORT_MAILTO = `mailto:${ACCOUNT_DELETION_SUPPORT_EMAIL}`

export type AccountDeletionPreviewErrorReason = 'rate-limited' | 'reconnect-required' | 'failed'
export type AccountDeletionSubmitFailure =
  | 'rate-limited'
  | 'already-frozen'
  | 'before-freeze'
  | 'after-freeze'
  | 'unknown-outcome'

export function SupportEmailLink(): React.JSX.Element {
  return (
    <a
      href={ACCOUNT_DELETION_SUPPORT_MAILTO}
      className="text-foreground underline underline-offset-2 transition-opacity hover:opacity-80"
    >
      {ACCOUNT_DELETION_SUPPORT_EMAIL}
    </a>
  )
}

export function AccountDeletionErrorNotice({
  title,
  detail
}: {
  title: string
  detail: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-lg border border-border bg-muted/20 px-3.5 py-3"
    >
      <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium leading-5">{title}</p>
        <p className="mt-0.5 text-xs leading-[18px] text-muted-foreground">{detail}</p>
      </div>
    </div>
  )
}

export function AccountDeletionPreviewErrorNotice({
  reason
}: {
  reason: AccountDeletionPreviewErrorReason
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
      t(
        'settings.deleteAccount.error.expiredDetail',
        'Sign in again to check your account status. If you already started a deletion, check your email.'
      )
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

export function AccountDeletionSubmitFailureNotice({
  failure
}: {
  failure: AccountDeletionSubmitFailure
}): React.JSX.Element {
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
  if (failure === 'already-frozen') {
    return (
      <AccountDeletionErrorNotice
        title={t(
          'settings.deleteAccount.error.alreadyFrozenTitle',
          'This account is already locked'
        )}
        detail={
          <Trans
            i18n={i18n}
            i18nKey="settings.deleteAccount.error.alreadyFrozenDetail"
            defaults="We can’t start a new deletion right now. Email <mail>help@stably.ai</mail> for help."
            components={{ mail: <SupportEmailLink /> }}
          />
        }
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
            defaults="We’ve been notified. Check your email, or email <mail>help@stably.ai</mail> with questions."
            components={{ mail: <SupportEmailLink /> }}
          />
        }
      />
    )
  }
  if (failure === 'unknown-outcome') {
    return (
      <AccountDeletionErrorNotice
        title={t(
          'settings.deleteAccount.error.unknownOutcomeTitle',
          'Couldn’t confirm whether deletion started'
        )}
        detail={
          <Trans
            i18n={i18n}
            i18nKey="settings.deleteAccount.error.unknownOutcomeDetail"
            defaults="The connection dropped before Orca got an answer. Check your email or check your account status before trying again. Questions: <mail>help@stably.ai</mail>."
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

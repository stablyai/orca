import { useState } from 'react'
import { Check, Copy, ExternalLink, RefreshCw, ShieldAlert, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { AntigravityVerificationTarget } from '../../../../shared/agent-accounts/antigravity/antigravity-account-verification'
import { Button } from '../ui/button'

/** Guided account-verification recovery shown when Google requires verification during agy sign-in. */
export function AntigravityVerificationCallout({
  verification,
  retryDisabled,
  retryError,
  onRetry,
  onDismiss,
  extraAction,
  compact = false
}: {
  verification: AntigravityVerificationTarget
  retryDisabled: boolean
  retryError?: string | null
  onRetry: () => void
  onDismiss?: () => void
  extraAction?: React.ReactNode
  /** Compact layout for inline surfaces like the native-chat sign-in strip. */
  compact?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [openedHref, setOpenedHref] = useState<string | null>(null)
  const copy = useClipboardTextCopyFeedback(verification.href)
  const hasDirectLink = verification.kind === 'verify'
  const opened = hasDirectLink && openedHref === verification.href

  const handleOpenLink = (event: React.MouseEvent<HTMLAnchorElement>): void => {
    const plainClick = !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
    if (event.button !== 0 || !plainClick) {
      return
    }
    event.preventDefault()
    if (hasDirectLink) {
      setOpenedHref(verification.href)
    }
    openAppHttpLink(verification.href, { destination: 'system' })
  }

  const description = hasDirectLink
    ? opened
      ? t(
          'accounts.antigravity.verificationOpenedBody',
          'Finished verifying in your browser? Sign in again to complete setup, or request a fresh link.'
        )
      : t(
          'accounts.antigravity.verificationBody',
          "Google requires verification for this Antigravity plan. Complete Google's check in your browser, then sign in again."
        )
    : t(
        'accounts.antigravity.verificationHelpBody',
        'Google requires verification for this Antigravity plan. Update agy CLI to get a direct verification link here, or check Google verification help, then sign in again.'
      )

  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      <Button asChild size="xs" variant={hasDirectLink && !opened ? 'default' : 'outline'}>
        <a
          href={verification.href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={handleOpenLink}
        >
          <ExternalLink />
          {hasDirectLink
            ? opened
              ? t('accounts.antigravity.openVerificationAgain', 'Open verification link')
              : t('accounts.antigravity.verifyGoogleAccount', 'Verify Google account')
            : t('accounts.antigravity.googleVerificationHelp', 'Google verification help')}
        </a>
      </Button>
      <Button
        type="button"
        size="xs"
        variant={opened || !hasDirectLink ? 'default' : 'outline'}
        disabled={retryDisabled}
        onClick={onRetry}
      >
        <RefreshCw />
        {t('accounts.antigravity.signInAgain', 'Sign in again')}
      </Button>
      {hasDirectLink ? (
        <Button type="button" size="xs" variant="ghost" onClick={() => void copy.copyText()}>
          {copy.status === 'copied' ? <Check /> : <Copy />}
          {copy.status === 'copied'
            ? t('accounts.antigravity.chatCopied', 'Copied')
            : t('accounts.antigravity.copyVerificationLink', 'Copy link')}
        </Button>
      ) : null}
      {extraAction}
    </div>
  )

  const retryErrorLine = retryError ? (
    <p role="alert" className="text-xs text-destructive">
      {retryError}
    </p>
  ) : null

  if (compact) {
    return (
      <div role="alert" className="mt-1.5 space-y-2">
        <p className="text-xs text-muted-foreground">{description}</p>
        {actions}
        {retryErrorLine}
        <p className="text-2xs text-muted-foreground">
          {hasDirectLink
            ? t(
                'accounts.antigravity.verificationLinkMeta',
                '{{host}} · Verification links expire after a few minutes.',
                { host: verification.host }
              )
            : verification.host}
        </p>
      </div>
    )
  }

  return (
    <div
      role="alert"
      data-antigravity-verification=""
      className="rounded-lg border border-border bg-card/60 px-3.5 py-3 shadow-xs"
    >
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-status-warning-text" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">
                {t('accounts.antigravity.verificationTitle', 'Account verification required')}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
            </div>
            {onDismiss ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('accounts.antigravity.dismissVerification', 'Dismiss')}
                title={t('accounts.antigravity.dismissVerification', 'Dismiss')}
                onClick={onDismiss}
              >
                <X className="size-3.5" />
              </Button>
            ) : null}
          </div>
          {actions}
          {retryErrorLine}
          <p className="text-2xs text-muted-foreground">
            {hasDirectLink
              ? t(
                  'accounts.antigravity.verificationLinkMeta',
                  '{{host}} · Verification links expire after a few minutes.',
                  { host: verification.host }
                )
              : verification.host}
          </p>
        </div>
      </div>
    </div>
  )
}

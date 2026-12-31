import { useEffect, useRef } from 'react'
import { CheckCircle2, XCircle } from 'lucide-react'
import type { InfisicalConnectionResult } from '#shared/project/secrets/project-secret-types'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
const LOGIN = 'infisical login'

export function InfisicalConnectionFeedback({
  result,
  busy,
  disabled,
  onVerify
}: {
  result?: InfisicalConnectionResult
  busy: boolean
  disabled: boolean
  onVerify: () => void
}) {
  const t = useTranslate()
  const status = busy ? undefined : result?.status
  let message: string | undefined
  switch (status) {
    case 'verified':
      message = t(
        'settings.project.infisical.connectionAccessHelp',
        'Link a secret and select Check to verify access.'
      )
      break
    case 'cli-missing':
      message = t(
        'settings.project.infisical.connectionCliMissing',
        'Install the Infisical CLI on this host.'
      )
      break
    case 'session-required':
      message = t(
        'settings.project.infisical.connectionLogin',
        'Sign in on this host outside Orca, then verify the connection.'
      )
      break
    case 'vault-unavailable':
      message = t(
        'settings.project.infisical.connectionVault',
        'Orca could not access the credential store on this host. Unlock it and try again.'
      )
      break
    case 'network':
      message = t(
        'settings.project.infisical.connectionNetwork',
        'Could not reach Infisical from this host. Check the connection and try again.'
      )
      break
    case 'domain-untrusted':
      message = t(
        'settings.project.infisical.connectionDomain',
        'Use a trusted HTTPS instance on this host.'
      )
      break
    case 'token-required':
      message = t(
        'settings.project.infisical.connectionTokenRequired',
        'Add a machine access token or select a token from the host environment.'
      )
      break
    case 'token-rejected':
      message = t(
        'settings.project.infisical.connectionTokenRejected',
        'Use a valid machine access token for this instance. Check whether it has expired.'
      )
      break
    case 'unavailable':
      message = t(
        'settings.project.infisical.connectionUnavailable',
        'Could not verify the connection on this host. Try again.'
      )
      break
    case undefined:
      break
  }
  const label = busy
    ? t('settings.project.infisical.connectionVerifying', 'Verifying connection…')
    : status === 'verified'
      ? t('settings.project.infisical.connectionVerified', 'Authentication verified')
      : status
        ? t('settings.project.infisical.connectionFailed', 'Verification failed')
        : ''
  const announcement = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const region = announcement.current
    if (!region || !label) {
      return
    }
    const timer = setTimeout(() => {
      region.textContent = message ? `${label}. ${message}` : label
    }, 100)
    return () => {
      clearTimeout(timer)
      region.textContent = ''
    }
  }, [label, message, result])
  return (
    <div className="space-y-2">
      <span ref={announcement} role="status" aria-atomic="true" className="sr-only" />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || busy}
          onClick={onVerify}
        >
          {t('settings.project.infisical.verifyConnection', 'Verify connection')}
        </Button>
        <span data-slot="infisical-verification-result" className="text-xs">
          {busy ? (
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <LoadingSpinner className="size-4" />
              {label}
            </span>
          ) : status === 'verified' ? (
            <span className="inline-flex items-center gap-1.5 text-status-success">
              <CheckCircle2 aria-hidden="true" className="size-4 shrink-0" />
              {label}
            </span>
          ) : status ? (
            <span className="inline-flex items-center gap-1.5 text-destructive">
              <XCircle aria-hidden="true" className="size-4 shrink-0" />
              {label}
            </span>
          ) : null}
        </span>
      </div>
      {message ? <p className="text-xs text-muted-foreground">{message}</p> : null}
      {status === 'session-required' ? (
        <div className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2.5 py-1.5">
          <code className="whitespace-nowrap font-mono text-xs">{LOGIN}</code>
          <CopyTextButton
            text={LOGIN}
            label={t('settings.project.infisical.copyLogin', 'Copy login command')}
          />
        </div>
      ) : null}
    </div>
  )
}

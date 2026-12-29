import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { hostCopyCodeText } from '@/lib/host-copy/host-copy-text'
import { GOOGLE_SIGN_IN_EXPIRED } from '../../../../../shared/google/google-connect-types'

/** Google's Access blocked page never returns to Orca, so the way out is offered up front. */
export function GoogleAccessBlockedLine({ onNewApp }: { onNewApp: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="text-xs text-muted-foreground">
      {t('bots.google.accessBlocked', 'Seeing ‘Access blocked’?')}{' '}
      <Button variant="link" size="inlineText" onClick={onNewApp}>
        {t('bots.google.setUpNewApp', 'Set up a new Google app')}
      </Button>
    </p>
  )
}

/** A failed sign-in's error in the UI language; an expired one (often Access blocked) also offers
 *  a new app. Expiry is read from the host's code or English, never from the translated text. */
export function GoogleSignInFailed({
  error,
  errorCode,
  onNewApp,
  className
}: {
  error: string
  errorCode?: string
  onNewApp?: () => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const expired = errorCode === 'googleSignInExpired' || error === GOOGLE_SIGN_IN_EXPIRED
  return (
    <div className={className}>
      <p role="alert" className="text-sm text-destructive">
        {hostCopyCodeText(errorCode, t) ?? error}
      </p>
      {onNewApp && expired ? <GoogleAccessBlockedLine onNewApp={onNewApp} /> : null}
    </div>
  )
}

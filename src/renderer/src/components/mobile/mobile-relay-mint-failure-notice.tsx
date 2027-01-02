import { useEffect, useState } from 'react'
import { CircleAlert, Loader2 } from 'lucide-react'
import { CopyActionButton } from '@/components/clipboard/CopyActionButton'
import { Button } from '../ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { MobileRelayMintFailure } from '#shared/remote-runtime/relay/mobile-relay-mint-failure'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { OrcaSignInButton, OrcaSignInWaitNotice } from '../orca-profiles/OrcaSignInProgress'
import { relayMintFailureCopy, relayMintRetryingCopy } from './relay-mint-failure-copy'
import { relaySignInPrompt } from './relay-sign-in-prompt'

export function MobileRelayMintFailureNotice({
  failure,
  onUseLan,
  onRetry,
  onCopyDiagnostics,
  className,
  compact = false,
  busy = false
}: {
  failure: MobileRelayMintFailure
  onUseLan: () => void
  onRetry: () => void
  onCopyDiagnostics: () => Promise<boolean>
  className?: string
  compact?: boolean
  busy?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const browserWaiting = useAppStoreKey('orcaProfileSignInProgress', (orcaProfileSignInProgress) =>
    Boolean(orcaProfileSignInProgress?.link)
  )
  // Why: a signed-out Relay fails every mint; "retry or use LAN" hides the one action that works.
  const signInPrompt = relaySignInPrompt(authStatus?.state, failure.code)
  const reconnectRequired = signInPrompt !== null
  const canSignIn = reconnectRequired && authStatus?.configured !== false
  const notEntitled = failure.code === 'relay_not_entitled'
  const [showBusyFeedback, setShowBusyFeedback] = useState(false)
  useEffect(() => {
    if (!busy) {
      setShowBusyFeedback(false)
      return
    }
    const timer = window.setTimeout(() => setShowBusyFeedback(true), 200)
    return () => window.clearTimeout(timer)
  }, [busy])
  const visibleBusy = busy && showBusyFeedback
  const { title, body } = visibleBusy
    ? relayMintRetryingCopy(t)
    : relayMintFailureCopy(failure, signInPrompt, t)

  return (
    <div
      className={cn(
        'flex w-full min-w-0 items-start gap-2 rounded-lg border p-3 text-xs',
        visibleBusy
          ? 'border-border bg-muted/40 text-foreground'
          : 'border-destructive/30 bg-destructive/10 text-destructive',
        className
      )}
      data-testid="relay-mint-failure-notice"
    >
      {visibleBusy ? (
        <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin" aria-hidden />
      ) : (
        <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      )}
      <div className="min-w-0 flex-1 space-y-2">
        <p
          className="min-w-0"
          role={visibleBusy ? 'status' : 'alert'}
          aria-live={visibleBusy ? 'polite' : 'assertive'}
        >
          <span className="font-medium">{title}</span> {body}
        </p>
        <div className="flex flex-wrap gap-2">
          {canSignIn ? (
            <OrcaSignInButton size={compact ? 'xs' : 'sm'} onConnected={onRetry} disabled={busy}>
              {signInPrompt === 'expired'
                ? t(
                    'auto.components.settings.MobilePairingConnectionOptions.signInAgain',
                    'Sign in again'
                  )
                : t(
                    'auto.components.settings.MobilePairingConnectionOptions.signIn',
                    'Sign in for Relay'
                  )}
            </OrcaSignInButton>
          ) : null}
          <Button
            type="button"
            size={compact ? 'xs' : 'sm'}
            variant={canSignIn ? 'outline' : 'default'}
            onClick={onUseLan}
          >
            {t('auto.components.mobile.MobileRelayMintFailureNotice.useLan', 'Use LAN')}
          </Button>
          {!reconnectRequired && !notEntitled ? (
            <Button
              type="button"
              size={compact ? 'xs' : 'sm'}
              variant="outline"
              onClick={onRetry}
              disabled={busy}
              className="min-w-28"
            >
              {visibleBusy ? <Loader2 className="animate-spin" /> : null}
              {visibleBusy
                ? t('auto.components.mobile.MobileRelayMintFailureNotice.retrying', 'Retrying…')
                : t('auto.components.mobile.MobileRelayMintFailureNotice.retry', 'Retry Relay')}
            </Button>
          ) : null}
          <CopyActionButton
            key={failure.code}
            size={compact ? 'xs' : 'sm'}
            variant="ghost-muted"
            copy={onCopyDiagnostics}
          >
            {t(
              'auto.components.mobile.MobileRelayMintFailureNotice.copyDiagnostics',
              'Copy diagnostics'
            )}
          </CopyActionButton>
        </div>
        {canSignIn && browserWaiting ? <OrcaSignInWaitNotice /> : null}
      </div>
    </div>
  )
}

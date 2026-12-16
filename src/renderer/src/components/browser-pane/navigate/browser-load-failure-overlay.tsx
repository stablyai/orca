import { SecuritySurface } from '@/components/ui/security-surface'
import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'

import { failedBrowserPageAttachments } from '../host-guest/lifecycle/browser-page-deferred-attach'
import { BrowserCookieRecoveryButton } from './browser-cookie-recovery-button'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  BrowserCertificateFailure,
  BrowserCertificateProceedFailureReason,
  BrowserCertificateProceedResult,
  BrowserLoadError
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  browserCertificatePresentationLoadError,
  browserCertificateProceedFailureKind,
  matchBrowserCertificateFailure
} from '../../../../../shared/browser/certificate-trust/browser-certificate-failure-match'
import {
  describeBrowserLoadFailure,
  type BrowserLoadFailureRoute
} from '../../../../../shared/browser/navigation/browser-load-failure'
import {
  formatLoadFailureDescription,
  formatLoadFailureTitle,
  isCertificateLoadError
} from './browser-notices'
import {
  BrowserLoadFailureAutoRetryStatus,
  type BrowserLoadFailureAutoRetry,
  type BrowserLoadFailureRetry
} from './browser-load-failure-auto-retry'

type BrowserLoadFailureOverlayProps = {
  cookieTarget?: { profileId: string; sshTargetId?: string }
  loadError: BrowserLoadError
  externalUrl?: string | null
  onRetry: BrowserLoadFailureRetry
  onOpenExternal?: (url: string) => void
  certificateFailure?: BrowserCertificateFailure | null
  expectedBrowserPageId?: string | null
  onProceedCertificate?: (challengeId: string) => Promise<BrowserCertificateProceedResult>
  /** Set for SSH-routed pages: connection failures usually mean the SSH host cannot reach the site. */
  sshRoutedHint?: boolean
  /** Set when the page's SSH host carries a persisted "Try anyway": undoes it so the connection check runs again. */
  onRecheckSshRoute?: (() => void) | null
  /** How the page reaches the network; omit when this pane can't tell. */
  route?: BrowserLoadFailureRoute | null
  /** Set by panes whose Retry goes out the page's own route, so the page can recover by itself. */
  autoRetry?: BrowserLoadFailureAutoRetry
}

type CertificateProceedAttempt = {
  challengeId: string
  state: 'submitting' | 'failed'
  showConnecting: boolean
  reason?: BrowserCertificateProceedFailureReason | 'request-failed'
}

function formatCertificateProceedFailure(
  reason: BrowserCertificateProceedFailureReason | 'request-failed',
  t: Translate = translate
): string {
  const kind = browserCertificateProceedFailureKind(reason)
  if (kind === 'expired') {
    return t(
      'browser.loadFailure.certificateChallengeExpired',
      'This certificate approval expired. Retry the page to request a new one.'
    )
  }
  if (kind === 'changed') {
    return t(
      'browser.loadFailure.certificateChallengeChanged',
      'The certificate request changed. Retry the page and review the new warning.'
    )
  }
  if (kind === 'request-failed') {
    return t(
      'browser.loadFailure.certificateProceedFailed',
      'Orca could not approve this certificate request. Retry the page and try again.'
    )
  }
  return t(
    'browser.loadFailure.certificateChallengeUnavailable',
    'This certificate request is no longer available. Retry the page to request a new one.'
  )
}

export function BrowserLoadFailureOverlay({
  cookieTarget,
  loadError,
  externalUrl,
  onRetry,
  onOpenExternal,
  certificateFailure,
  expectedBrowserPageId,
  onProceedCertificate,
  sshRoutedHint,
  onRecheckSshRoute,
  route = null,
  autoRetry
}: BrowserLoadFailureOverlayProps): React.JSX.Element {
  const t = useTranslate()
  const connectingTimerRef = useRef<{
    challengeId: string
    timer: ReturnType<typeof setTimeout>
  } | null>(null)
  const [proceedAttempt, setProceedAttempt] = useState<CertificateProceedAttempt | null>(null)
  const matchingCertificateFailure = matchBrowserCertificateFailure({
    loadError,
    certificateFailure,
    expectedBrowserPageId,
    canProceed: Boolean(onProceedCertificate)
  })
  const presentationLoadError = browserCertificatePresentationLoadError(
    loadError,
    matchingCertificateFailure
  )
  const certificateError = isCertificateLoadError(presentationLoadError)
  const failure = describeBrowserLoadFailure(presentationLoadError, route)
  const description = formatLoadFailureDescription(presentationLoadError, failure, sshRoutedHint, t)
  const activeProceedAttempt =
    proceedAttempt?.challengeId === matchingCertificateFailure?.challengeId ? proceedAttempt : null
  const actionsDisabled = activeProceedAttempt?.state === 'submitting'

  useEffect(() => {
    return () => {
      if (connectingTimerRef.current) {
        clearTimeout(connectingTimerRef.current.timer)
        connectingTimerRef.current = null
      }
    }
  }, [matchingCertificateFailure?.challengeId])

  const proceedCertificate = (): void => {
    if (!matchingCertificateFailure || !onProceedCertificate || actionsDisabled) {
      return
    }
    const challengeId = matchingCertificateFailure.challengeId
    setProceedAttempt({ challengeId, state: 'submitting', showConnecting: false })
    connectingTimerRef.current = {
      challengeId,
      timer: setTimeout(() => {
        setProceedAttempt((current) =>
          current?.challengeId === challengeId && current.state === 'submitting'
            ? { ...current, showConnecting: true }
            : current
        )
      }, 200)
    }
    void onProceedCertificate(challengeId)
      .then((result) => {
        if (connectingTimerRef.current?.challengeId === challengeId) {
          clearTimeout(connectingTimerRef.current.timer)
          connectingTimerRef.current = null
        }
        if (!result.ok) {
          setProceedAttempt((current) =>
            current?.challengeId === challengeId
              ? {
                  challengeId,
                  state: 'failed',
                  showConnecting: false,
                  reason: result.reason
                }
              : current
          )
        }
      })
      .catch(() => {
        if (connectingTimerRef.current?.challengeId === challengeId) {
          clearTimeout(connectingTimerRef.current.timer)
          connectingTimerRef.current = null
        }
        setProceedAttempt((current) =>
          current?.challengeId === challengeId
            ? {
                challengeId,
                state: 'failed',
                showConnecting: false,
                reason: 'request-failed'
              }
            : current
        )
      })
  }
  const recoveryId =
    expectedBrowserPageId &&
    (presentationLoadError.cause === 'invalid_rows' ||
      presentationLoadError.cause === 'cookies_incomplete')
      ? failedBrowserPageAttachments.get(expectedBrowserPageId)?.recoveryId
      : undefined
  const retryButton = (
    <Button
      size="sm"
      variant={recoveryId || (certificateError && externalUrl) ? 'outline' : 'default'}
      disabled={actionsDisabled}
      onClick={() => void onRetry()}
    >
      {t('browser.loadFailure.retry', 'Retry')}
    </Button>
  )
  const certificateActions = (
    <>
      {externalUrl && onOpenExternal ? (
        <Button size="sm" disabled={actionsDisabled} onClick={() => onOpenExternal(externalUrl)}>
          {t('browser.loadFailure.openExternally', 'Open Externally')}
        </Button>
      ) : null}
      {retryButton}
      {matchingCertificateFailure ? (
        <Button
          size="sm"
          variant="ghost"
          className="w-48"
          disabled={actionsDisabled}
          onClick={proceedCertificate}
        >
          {activeProceedAttempt?.state === 'submitting' && activeProceedAttempt.showConnecting ? (
            <>
              <Loader2 className="animate-spin" />
              {t('browser.loadFailure.connecting', 'Connecting…')}
            </>
          ) : (
            t('browser.loadFailure.proceedUnsafe', 'Proceed Anyway (Unsafe)')
          )}
        </Button>
      ) : null}
    </>
  )
  return (
    <SecuritySurface>
      <div className="scrollbar-sleek absolute inset-0 z-20 overflow-y-auto bg-background">
        <div className="flex min-h-full items-center justify-center px-8 pt-12 pb-24">
          <div aria-live="polite" className="w-full max-w-lg">
            <h2 className="text-xl font-semibold text-balance text-foreground">
              {formatLoadFailureTitle(presentationLoadError, failure, t)}
            </h2>
            {description ? (
              <p className="mt-2 text-sm text-pretty text-muted-foreground">{description}</p>
            ) : null}
            {failure.errorName ? (
              <p className="mt-3 font-mono text-xs text-muted-foreground">{failure.errorName}</p>
            ) : null}
            {activeProceedAttempt?.state === 'failed' && activeProceedAttempt.reason ? (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {formatCertificateProceedFailure(activeProceedAttempt.reason, t)}
              </p>
            ) : null}
            <div className="mt-6 flex flex-wrap items-center gap-2">
              {certificateError ? (
                certificateActions
              ) : (
                <>
                  {recoveryId && cookieTarget ? (
                    <BrowserCookieRecoveryButton {...cookieTarget} recoveryId={recoveryId} />
                  ) : null}
                  {retryButton}
                  {onRecheckSshRoute ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="browser-load-failure-recheck-ssh-route"
                      onClick={onRecheckSshRoute}
                    >
                      {t('browser.loadFailure.recheckSshRoute', 'Run connection check')}
                    </Button>
                  ) : null}
                </>
              )}
            </div>
            <BrowserLoadFailureAutoRetryStatus
              failureKey={`${presentationLoadError.validatedUrl}\n${failure.kind}`}
              failure={failure}
              autoRetry={autoRetry}
              retry={onRetry}
            />
          </div>
        </div>
      </div>
    </SecuritySurface>
  )
}

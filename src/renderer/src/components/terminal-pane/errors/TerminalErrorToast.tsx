import {
  isSshReconnectOwnedTerminalError,
  shouldOfferDaemonRestart,
  isUnansweringDaemonError,
  isExplainedTerminalError,
  isRemoteTerminalClosedError,
  isPaneOwnerRecoveryError,
  isPaneOwnerUnaskedDaemonError,
  isSilentDaemonError,
  isFolderWorkspacePathOnlyError,
  isHostIdleStoppedText,
  humanizeTerminalError
} from './terminal-error-display'
import { useEffect, useState } from 'react'
import { AlertTriangle, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { isAgentLaunchOnlyError } from '@/lib/agent-session/launch/failure/agent-launch-pane-notice-text'
import { hasClientEnvironmentFooter } from '../../../../../shared/feedback/client-environment-info'
import {
  failedSpawnEnvironmentFooter,
  withoutTerminalSpawnIssueRequest
} from './terminal-spawn-error-display'
import { isWslDistroHoldText } from '@/runtime/hosts/wsl/wsl-distro-hold-copy'
import { isWslDistroMissingOnlyText } from '@/runtime/hosts/wsl/wsl-distro-missing-copy'
import { wslBridgeOfflineRefusal } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { isSshSignInRequiredTerminalError } from './terminal-ssh-sign-in-error'
import { runWithFinally } from '@/lib/run-with-finally'
import type { PaneOwnerRetryOutcome } from '../pty-transport/pty-transport-types'
import { notifyDaemonSessionInventoryInvalidated } from '../../shared/daemon-session-inventory-invalidation'
import { withReleasedPaneOwnerCode } from '../../../../../shared/terminal/pty/lifecycle/pane-owner-unasked-daemon'

export function TerminalErrorToast({
  error,
  sshReconnectOwned = false,
  agentId,
  paneOnClient = true,
  onDismiss,
  onRestartDaemon,
  onRetry,
  onRestoreTerminalFocus,
  onOpenNewTerminal,
  onClosePane,
  onConnectHost,
  wslBridgeDistro = null
}: {
  error: string
  sshReconnectOwned?: boolean
  agentId?: string | null
  /** False for a pane on an SSH or remote host, or one whose host is not yet known. */
  paneOnClient?: boolean
  onDismiss: () => void
  onRestartDaemon?: () => void
  onRetry?: () => Promise<PaneOwnerRetryOutcome>
  onRestoreTerminalFocus?: () => void
  /** Leaves this pane and its saved session untouched. */
  onOpenNewTerminal?: () => void
  /** Dismissing only hides the toast; the dead pane needs a way out from where the user is looking (#21342). */
  onClosePane?: () => void
  /** The pane's WSL host waits on the user's Connect (WSL hosts off) or Start (stopped idle): an expected state, not a bug. */
  onConnectHost?: () => Promise<boolean>
  /** The distro whose `\\wsl.localhost` share holds this pane's workspace, if any. */
  wslBridgeDistro?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  // An SSH host state (reconnecting, or waiting for the user to sign in), not a bug to report.
  const sshState =
    sshReconnectOwned ||
    isSshSignInRequiredTerminalError(error) ||
    isSshReconnectOwnedTerminalError(error)
  // A host waiting on the user's Connect is a host state too: no issue link, and Connect fixes it.
  const hostStoppedIdle = isHostIdleStoppedText(error)
  const hostState = sshState || onConnectHost !== undefined || hostStoppedIdle
  // Why: the client's OS and shell describe neither the host nor its shell, and the renderer knows neither.
  const showClientEnvironment = paneOnClient && !hostState
  const paneOwnerUnverified = isPaneOwnerRecoveryError(error)
  const silentService = isSilentDaemonError(error)
  const showDaemonRestart =
    !hostState &&
    onRestartDaemon &&
    !silentService &&
    (shouldOfferDaemonRestart(error) || (paneOnClient && isUnansweringDaemonError(error)))
  // Restart cannot recover a session after its owning daemon exits.
  const showIssueLink =
    !hostState &&
    !paneOwnerUnverified &&
    !showDaemonRestart &&
    !isAgentLaunchOnlyError(error) &&
    !isExplainedTerminalError(error) &&
    !isFolderWorkspacePathOnlyError(error) &&
    !isWslDistroHoldText(error) &&
    !isWslDistroMissingOnlyText(error) &&
    wslBridgeOfflineRefusal(error) === null
  const [retryResult, setRetryResult] = useState<PaneOwnerRetryOutcome>(true)
  // Why the plain hold copy: a restart cannot help while the session runs in another tab.
  const humanizedError = humanizeTerminalError(
    retryResult === 'running-elsewhere' ? withReleasedPaneOwnerCode(error) : error,
    agentId,
    t,
    { bridgeDistro: wslBridgeDistro }
  )
  // Why: the toast appends its own linked request, so the host's plain-text one would repeat it.
  const displayError = showIssueLink
    ? withoutTerminalSpawnIssueRequest(humanizedError)
    : humanizedError
  // The sidebar's restart notice polls once a minute; this pane already knows.
  useEffect(() => {
    if (silentService) {
      notifyDaemonSessionInventoryInvalidated()
    }
  }, [silentService])
  const [retrying, setRetrying] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [environmentFooter, setEnvironmentFooter] = useState<{
    error: string
    footer: string
  } | null>(null)

  // Why: a select-all copy should carry details loaded asynchronously from preload.
  useEffect(() => {
    if (!showClientEnvironment || hasClientEnvironmentFooter(displayError)) {
      return
    }
    let cancelled = false
    void failedSpawnEnvironmentFooter(displayError).then((footer) => {
      if (!cancelled) {
        setEnvironmentFooter({ error: displayError, footer })
      }
    })
    return () => {
      cancelled = true
    }
  }, [displayError, showClientEnvironment])

  const footer =
    showClientEnvironment && environmentFooter?.error === displayError
      ? environmentFooter.footer
      : ''
  const copyText = footer ? `${displayError}\n\n${footer}` : displayError
  const handleRetry = async (): Promise<void> => {
    if (!onRetry || retrying) {
      return
    }
    onRestoreTerminalFocus?.()
    setRetrying(true)
    setRetryResult(true)
    await runWithFinally(
      async () => {
        try {
          setRetryResult(await onRetry())
        } catch {
          // Keep the safety warning available when a best-effort remount cannot start.
          setRetryResult(false)
        }
      },
      () => setRetrying(false)
    )
  }

  return (
    <div
      data-terminal-error-toast
      data-terminal-error-kind={
        paneOwnerUnverified
          ? 'owner-unverified'
          : sshState
            ? 'ssh'
            : hostState
              ? 'host-connect'
              : 'error'
      }
      role="alert"
      className={`scrollbar-sleek pointer-events-auto absolute inset-x-3 bottom-[min(0.75rem,10%)] z-50 flex max-h-[calc(100%-min(1.5rem,20%))] flex-col overflow-y-auto rounded-xl border bg-card text-card-foreground shadow-floating outline-none focus-visible:ring-2 focus-visible:ring-ring ${paneOwnerUnverified || hostState ? 'border-border' : 'border-destructive/50'}`}
    >
      <div className="flex shrink-0 items-start gap-3 p-4">
        <span
          className={
            paneOwnerUnverified || hostState
              ? 'flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground'
              : 'flex size-8 shrink-0 items-center justify-center rounded-md bg-destructive/10 text-destructive'
          }
        >
          <AlertTriangle className="size-4" />
        </span>
        <div className="min-w-0 flex-1 pt-1">
          <div className="text-sm font-semibold leading-5">
            {paneOwnerUnverified || hostState
              ? t('auto.components.terminal.pane.TerminalErrorToast.title', 'Terminal issue')
              : t('auto.components.terminal.pane.TerminalErrorToast.errorTitle', 'Terminal error')}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <CopyTextButton
            text={copyText}
            label={t(
              'auto.components.terminal.pane.TerminalErrorToast.copyErrorDetails',
              'Copy error details'
            )}
          />
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={onDismiss}
            aria-label={t('terminal.paneTopBanner.dismiss', 'Dismiss')}
          >
            <X />
          </Button>
        </div>
      </div>
      <div className="shrink-0 px-4 pb-4">
        <div className="whitespace-pre-wrap break-words text-sm leading-5">{displayError}</div>
        {onRetry && !paneOwnerUnverified ? (
          <p className="mt-3 text-xs text-muted-foreground">
            {t(
              'auto.components.terminal.pane.TerminalErrorToast.wslStartRetryHint',
              'WSL took too long to answer. When WSL is ready, Retry starts this terminal again and runs any command still waiting for it.'
            )}
          </p>
        ) : null}
        {showDaemonRestart ? (
          <p className="mt-3 text-xs text-muted-foreground">
            {t(
              'auto.components.terminal.pane.TerminalErrorToast.cc6d997c65',
              'Restart the terminal daemon from here to clear stale daemon state.'
            )}
          </p>
        ) : showIssueLink ? (
          <p className="mt-3 text-xs text-muted-foreground">
            {t(
              'auto.components.terminal.pane.TerminalErrorToast.5c8ce20be6',
              'If this persists, please'
            )}{' '}
            <a
              href="https://github.com/stablyai/orca/issues"
              className="underline underline-offset-2"
            >
              {t('auto.components.terminal.pane.TerminalErrorToast.a7e2fd2699', 'file an issue')}
            </a>
            .
          </p>
        ) : null}
        {footer ? (
          <div className="mt-3 whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">
            {footer}
          </div>
        ) : null}
        {onRetry && retryResult !== true ? (
          <p className="mt-3 text-xs text-destructive">
            {retryResult === 'running-elsewhere'
              ? t(
                  'auto.components.terminal.pane.TerminalErrorToast.retryRunningElsewhere',
                  'This agent session is already running in another tab.'
                )
              : retryResult === 'held' && isPaneOwnerUnaskedDaemonError(error) && !silentService
                ? t(
                    'auto.components.terminal.pane.TerminalErrorToast.retryStillHeld',
                    'Still held. Quit and reopen Orca.'
                  )
                : t(
                    'auto.components.terminal.pane.TerminalErrorToast.retryUnavailable',
                    'Retry could not reconnect yet. Try again shortly.'
                  )}
          </p>
        ) : null}
        {showDaemonRestart ||
        onConnectHost ||
        onRetry ||
        (paneOwnerUnverified && onOpenNewTerminal) ||
        (onClosePane && isRemoteTerminalClosedError(error)) ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {onConnectHost ? (
              <Button
                size="sm"
                disabled={connecting}
                onClick={() => {
                  setConnecting(true)
                  void onConnectHost().finally(() => setConnecting(false))
                }}
              >
                {connecting && hostStoppedIdle ? <LoadingSpinner /> : null}
                {hostStoppedIdle
                  ? t('components.native-chat.hostOutage.start', 'Start')
                  : t('auto.components.terminal.pane.TerminalErrorToast.connectHost', 'Connect')}
              </Button>
            ) : null}
            {showDaemonRestart ? (
              <Button size="sm" onClick={onRestartDaemon}>
                {t('auto.components.terminal.pane.TerminalErrorToast.e4aa243f8c', 'Restart daemon')}
              </Button>
            ) : null}
            {silentService && onRestartDaemon ? (
              <Button size="sm" onClick={onRestartDaemon}>
                {t('terminal.unkeptTerminalsBanner.restart', 'Restart service')}
              </Button>
            ) : null}
            {onRetry ? (
              <Button
                variant={silentService ? 'secondary' : 'default'}
                size="sm"
                onClick={() => void handleRetry()}
                disabled={retrying}
              >
                {retrying
                  ? t('auto.components.terminal.pane.TerminalErrorToast.retrying', 'Retrying…')
                  : t('auto.components.terminal.pane.TerminalErrorToast.retry', 'Retry')}
              </Button>
            ) : null}
            {paneOwnerUnverified && onOpenNewTerminal ? (
              <Button
                variant={onRetry ? 'secondary' : 'default'}
                size="sm"
                onClick={onOpenNewTerminal}
              >
                {t(
                  'auto.components.terminal.pane.TerminalErrorToast.openNewTerminal',
                  'Open new terminal'
                )}
              </Button>
            ) : null}
            {onClosePane && isRemoteTerminalClosedError(error) ? (
              <Button variant="outline" size="sm" onClick={onClosePane}>
                {t('auto.components.terminal.pane.TerminalContextMenu.8c17d6786d', 'Close Pane')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

import { app, clipboard } from 'electron'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { shouldRecoverRendererAfterProcessGone } from '../../crash-reporting/process-exits/process-gone-classification'
import { isWindowlessLaunch } from '../../window/activation/foreground-activation-policy'
import type {
  CreateMainWindowOptions,
  MainWindowLoadObserver
} from '../../window/main-window/main-window-contracts'
import { mainWindowLoadErrorCode } from '../../window/renderer-recovery/main-window-load-error-code'
import { probeRendererLaunchCapacity } from '../../window/renderer-recovery/renderer-launch-failure-probe'
import type { RendererLivenessAtDeath } from '../../window/renderer-recovery/renderer-liveness-at-death'
import {
  createWindowsPreDocumentCrashSignatureTracker,
  presentInstalledBundleTerminalPrompt,
  presentRendererRecoveryPrompt,
  type InstalledBundleTerminalPromptKind,
  type RendererRecoveryPromptFailure
} from '../../window/renderer-recovery/renderer-recovery-prompt'
import { mainWindow } from '../../window/app-window-registry'
import {
  describeInstallDirAclPoison,
  isInstallDirAclSuspect,
  waitForInstallDirAclVerdict
} from '../windows-install-permissions/windows-install-dir-acl-recovery'
import {
  installedBundleRestart,
  isQuittingOrUpdating,
  setInstalledBundleTerminalPromptHandler
} from '../quit/installed-bundle-restart'
import { getExpectedTeardownScope } from './main-window-lifecycle-flags'
import { quitFromUserCommand, showMessageBoxOnMainWindow } from './main-window-actions'

// Serialize recovery and terminal bundle prompts so native dialogs never stack.
let promptQueue: Promise<void> = Promise.resolve()

function enqueuePrompt(run: () => Promise<void>): Promise<void> {
  const next = promptQueue.then(run, run)
  promptQueue = next.catch(() => undefined)
  return next
}

export function showInstalledBundleTerminalPrompt(
  kind: InstalledBundleTerminalPromptKind
): Promise<void> {
  if (isQuittingOrUpdating() || isWindowlessLaunch()) {
    return Promise.resolve()
  }
  return enqueuePrompt(() =>
    presentInstalledBundleTerminalPrompt({
      kind,
      isQuitting: () => isQuittingOrUpdating() || isWindowlessLaunch(),
      showMessageBox: showMessageBoxOnMainWindow,
      quit: quitFromUserCommand
    })
  )
}

// After automatic recovery stops, only main-process dialogs can offer retry/quit on a blank window.
export async function showRendererRecoveryPrompt(
  recentRecoveryCount: number,
  failure: RendererRecoveryPromptFailure | undefined,
  retry: () => void,
  availableCommitMB?: number,
  windowsPreDocumentCrashSignature?: boolean
): Promise<void> {
  if (
    windowsPreDocumentCrashSignature &&
    failure !== 'launch-failed' &&
    failure !== 'low-commit' &&
    isInstallDirAclSuspect()
  ) {
    // Wait outside the prompt queue so a confirmed missing-bundle Quit dialog is never delayed.
    await waitForInstallDirAclVerdict()
  }
  await enqueuePrompt(() =>
    presentRendererRecoveryPrompt({
      recentRecoveryCount,
      ...(failure ? { failure } : {}),
      ...(availableCommitMB === undefined ? {} : { availableCommitMB }),
      ...(windowsPreDocumentCrashSignature ? { windowsPreDocumentCrashSignature: true } : {}),
      isQuitting: () =>
        isQuittingOrUpdating() ||
        isWindowlessLaunch() ||
        installedBundleRestart.isReloadSuppressed(),
      diagnose: describeInstallDirAclPoison,
      isInstallDirAclSuspect,
      waitForInstallDirAclVerdict,
      probeLaunchCapacity: () => probeRendererLaunchCapacity(),
      showMessageBox: showMessageBoxOnMainWindow,
      copyToClipboard: (text) => clipboard.writeText(text),
      reload: () => {
        if (isQuittingOrUpdating()) {
          return
        }
        if (installedBundleRestart.isReloadSuppressed()) {
          void installedBundleRestart.canRecoverRenderer()
          return
        }
        const window = mainWindow()
        if (!window) {
          return
        }
        recordDurableCrashBreadcrumb('renderer_recovery_manual_retry')
        // Keep the breaker open after manual retry; watchdog stalled retries so the default Reload cannot return users to a silent hang.
        retry()
      },
      quit: quitFromUserCommand
    })
  )
}

function isCurrentMainWindow(webContentsId: number): boolean {
  const current = mainWindow()
  return (
    current !== null &&
    !current.isDestroyed() &&
    current.webContents.id === webContentsId &&
    !isQuittingOrUpdating()
  )
}

/** Per-window recovery bridge shared across initial load, recovery reloads, and renderer death. */
export function createMainWindowRecoveryBridge() {
  setInstalledBundleTerminalPromptHandler(showInstalledBundleTerminalPrompt)
  const windowsCrashSignature = createWindowsPreDocumentCrashSignatureTracker({
    isPackaged: app.isPackaged,
    platform: process.platform
  })
  return {
    onUnplannedRendererDeath: (
      details: Electron.RenderProcessGoneDetails,
      webContentsId: number,
      liveness: RendererLivenessAtDeath
    ): void => {
      windowsCrashSignature.recordRendererDeath(details, liveness)
      if (app.isPackaged && isCurrentMainWindow(webContentsId)) {
        void installedBundleRestart.onRendererFailure()
      }
    },
    shouldRecoverRenderer: (
      details: Electron.RenderProcessGoneDetails,
      webContentsId: number
    ): boolean =>
      !installedBundleRestart.isReloadSuppressed() &&
      isCurrentMainWindow(webContentsId) &&
      shouldRecoverRendererAfterProcessGone({
        reason: details.reason,
        expectedTeardown: getExpectedTeardownScope(webContentsId, false)
      }),
    ...(app.isPackaged
      ? { canRecoverRenderer: () => installedBundleRestart.canRecoverRenderer() }
      : {}),
    onRendererRecoveryExhausted: (
      info: Parameters<NonNullable<CreateMainWindowOptions['onRendererRecoveryExhausted']>>[0]
    ): void => {
      const { details, recentRecoveryCount, cause, lowCommit, retry } = info
      recordDurableCrashBreadcrumb(
        cause === 'reload-stalled'
          ? 'renderer_recovery_reload_exhausted'
          : cause === 'launch-failed'
            ? 'renderer_recovery_launch_backoff_exhausted'
            : cause === 'low-commit'
              ? 'renderer_recovery_low_commit_prompt'
              : 'renderer_recovery_circuit_breaker_open',
        {
          reason: details.reason,
          exitCode: details.exitCode ?? null,
          recentRecoveryCount,
          ...lowCommit
        }
      )
      void showRendererRecoveryPrompt(
        recentRecoveryCount,
        cause,
        retry,
        lowCommit?.availableCommitMB,
        windowsCrashSignature.matchesExhaustedSignature(cause)
      )
    },
    onRecoveryReloadOutcome: (
      webContentsId: number,
      {
        status,
        ...outcome
      }: Parameters<NonNullable<CreateMainWindowOptions['onRecoveryReloadOutcome']>>[0]
    ): void => {
      recordDurableCrashBreadcrumb(`renderer_recovery_reload_${status}`, outcome)
      if (!isCurrentMainWindow(webContentsId)) {
        return
      }
      if (status === 'loaded') {
        windowsCrashSignature.recordLoadSucceeded()
      } else if (status === 'failed' && outcome.errorCode && outcome.errorCode !== 'ERR_ABORTED') {
        windowsCrashSignature.recordLoadError(outcome.errorCode)
        if (app.isPackaged) {
          void installedBundleRestart.onRendererFailure()
        }
      }
    },
    wrapInitialLoadObserver: (
      webContentsId: number,
      observer?: MainWindowLoadObserver
    ): MainWindowLoadObserver => {
      let settled = false
      return {
        onLoaded: () => {
          if (settled) {
            return
          }
          settled = true
          windowsCrashSignature.recordLoadSucceeded()
          observer?.onLoaded?.()
        },
        onError: (error) => {
          if (settled) {
            return
          }
          settled = true
          const errorCode = mainWindowLoadErrorCode(error)
          observer?.onError?.(error)
          if (!isCurrentMainWindow(webContentsId) || errorCode === 'ERR_ABORTED') {
            return
          }
          windowsCrashSignature.recordLoadError(errorCode)
          if (app.isPackaged) {
            void installedBundleRestart.onRendererFailure()
          }
        }
      }
    }
  }
}

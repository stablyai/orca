import { app, clipboard } from 'electron'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { isWindowlessLaunch } from '../../window/activation/foreground-activation-policy'
import type { MainWindowLoadObserver } from '../../window/main-window/main-window-contracts'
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
import { quitFromUserCommand, showMessageBoxOnMainWindow } from './main-window-actions'

// Serialize recovery and terminal bundle prompts so native dialogs never stack.
let promptQueue: Promise<void> = Promise.resolve()
const enqueuePrompt = (run: () => Promise<void>): Promise<void> => {
  const next = promptQueue.then(run, run)
  promptQueue = next.catch(() => undefined)
  return next
}
const isPromptSuppressed = (): boolean => isQuittingOrUpdating() || isWindowlessLaunch()

export function showInstalledBundleTerminalPrompt(
  kind: InstalledBundleTerminalPromptKind
): Promise<void> {
  return isPromptSuppressed()
    ? Promise.resolve()
    : enqueuePrompt(() =>
        presentInstalledBundleTerminalPrompt({
          kind,
          isQuitting: isPromptSuppressed,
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
    // Wait outside the queue so a confirmed missing-bundle Quit dialog is never delayed.
    await waitForInstallDirAclVerdict()
  }
  await enqueuePrompt(() =>
    presentRendererRecoveryPrompt({
      recentRecoveryCount,
      failure,
      availableCommitMB,
      windowsPreDocumentCrashSignature,
      isQuitting: () => isPromptSuppressed() || installedBundleRestart.isReloadSuppressed(),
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
        if (mainWindow()) {
          recordDurableCrashBreadcrumb('renderer_recovery_manual_retry')
          retry()
        }
      },
      quit: quitFromUserCommand
    })
  )
}

export function isCurrentRecoveryMainWindow(webContentsId: number): boolean {
  const current = mainWindow()
  return Boolean(
    current &&
    !current.isDestroyed() &&
    current.webContents.id === webContentsId &&
    !isQuittingOrUpdating()
  )
}

/** Per-window evidence and bundle-failure observer shared across initial load, reloads, and death. */
export function createMainWindowBundleRecovery() {
  setInstalledBundleTerminalPromptHandler(showInstalledBundleTerminalPrompt)
  const signature = createWindowsPreDocumentCrashSignatureTracker({
    isPackaged: app.isPackaged,
    platform: process.platform
  })
  const noteFailureError = (webContentsId: number, errorCode: string): void => {
    if (!isCurrentRecoveryMainWindow(webContentsId) || errorCode === 'ERR_ABORTED') {
      return
    }
    signature.recordLoadError(errorCode)
    if (app.isPackaged) {
      void installedBundleRestart.onRendererFailure()
    }
  }
  return {
    matchesExhaustedSignature: signature.matchesExhaustedSignature,
    onUnplannedDeath: (
      details: Electron.RenderProcessGoneDetails,
      webContentsId: number,
      liveness: RendererLivenessAtDeath
    ): void => {
      signature.recordRendererDeath(details, liveness)
      if (app.isPackaged && isCurrentRecoveryMainWindow(webContentsId)) {
        void installedBundleRestart.onRendererFailure()
      }
    },
    onReloadOutcome: (
      webContentsId: number,
      status: 'loaded' | 'timeout' | 'failed',
      errorCode?: string
    ): void => {
      if (!isCurrentRecoveryMainWindow(webContentsId)) {
        return
      }
      if (status === 'loaded') {
        signature.recordLoadSucceeded()
      } else if (status === 'failed' && errorCode) {
        noteFailureError(webContentsId, errorCode)
      }
    },
    wrapLoadObserver: (
      webContentsId: number,
      observer?: MainWindowLoadObserver
    ): MainWindowLoadObserver => {
      let settled = false
      const settleOnce = (fn: () => void): void => {
        if (!settled) {
          settled = true
          fn()
        }
      }
      return {
        onLoaded: () =>
          settleOnce(() => {
            signature.recordLoadSucceeded()
            observer?.onLoaded?.()
          }),
        onError: (error) =>
          settleOnce(() => {
            observer?.onError?.(error)
            noteFailureError(webContentsId, mainWindowLoadErrorCode(error))
          })
      }
    }
  }
}

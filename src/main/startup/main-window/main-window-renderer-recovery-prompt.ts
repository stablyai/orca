import { app, clipboard } from 'electron'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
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
  type InstalledBundleTerminalPromptKind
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
let activeGen = 0
let activeWebContentsId: number | null = null

const enqueuePrompt = (run: () => Promise<void>): Promise<void> => {
  const next = promptQueue.then(run, run)
  // Keep the queue advancing while propagating rejections to the caller (e.g. terminal prompt latch).
  promptQueue = next.catch(() => undefined)
  return next
}
const isPromptSuppressed = (): boolean => isQuittingOrUpdating() || isWindowlessLaunch()
const isGenActive = (gen: number, id: number | null): boolean =>
  gen === activeGen && (id === null || isCurrentRecoveryMainWindow(id))

function invalidateRecovery(id?: number): void {
  if (id !== undefined && activeWebContentsId !== id) {
    return
  }
  activeGen += 1
  if (id !== undefined && !isCurrentRecoveryMainWindow(id)) {
    activeWebContentsId = null
  }
  installedBundleRestart.invalidatePendingChecks()
}

function showInstalledBundleTerminalPrompt(kind: InstalledBundleTerminalPromptKind): Promise<void> {
  const [gen, targetId] = [activeGen, activeWebContentsId]
  const inactive = (): boolean => isPromptSuppressed() || !isGenActive(gen, targetId)
  return inactive()
    ? Promise.resolve()
    : enqueuePrompt(() =>
        presentInstalledBundleTerminalPrompt({
          kind,
          isQuitting: inactive,
          showMessageBox: showMessageBoxOnMainWindow,
          quit: quitFromUserCommand
        })
      )
}

type ExhaustedPromptInfo = Parameters<
  NonNullable<CreateMainWindowOptions['onRendererRecoveryExhausted']>
>[0]

// After automatic recovery stops, only main-process dialogs can offer retry/quit on a blank window.
export async function showRendererRecoveryPrompt(
  info: ExhaustedPromptInfo,
  windowsCrashSignature?: () => boolean
): Promise<void> {
  const [gen, targetId] = [activeGen, info.webContentsId]
  const stale = (): boolean =>
    isPromptSuppressed() ||
    installedBundleRestart.isReloadSuppressed() ||
    !isGenActive(gen, targetId)
  try {
    await enqueuePrompt(() =>
      presentRendererRecoveryPrompt({
        recentRecoveryCount: info.recentRecoveryCount,
        failure: info.cause,
        availableCommitMB: info.lowCommit?.availableCommitMB,
        windowsPreDocumentCrashSignature: windowsCrashSignature,
        isQuitting: stale,
        diagnose: describeInstallDirAclPoison,
        isInstallDirAclSuspect,
        waitForInstallDirAclVerdict,
        probeLaunchCapacity: probeRendererLaunchCapacity,
        showMessageBox: showMessageBoxOnMainWindow,
        copyToClipboard: (text) => clipboard.writeText(text),
        reload: () => {
          recordDurableCrashBreadcrumb('renderer_recovery_manual_retry')
          info.retry()
        },
        quit: quitFromUserCommand
      })
    )
  } catch (error) {
    console.warn(
      '[window] Recovery prompt failed:',
      error instanceof Error ? error.name : typeof error
    )
  } finally {
    info.releasePrompt?.()
  }
}

export function isCurrentRecoveryMainWindow(id: number): boolean {
  const win = mainWindow()
  return Boolean(win && !win.isDestroyed() && win.webContents.id === id && !isQuittingOrUpdating())
}

/** Per-window evidence and bundle-failure observer shared across initial load, reloads, and death. */
export function createMainWindowBundleRecovery() {
  invalidateRecovery()
  activeWebContentsId = null
  setInstalledBundleTerminalPromptHandler(showInstalledBundleTerminalPrompt)
  const sig = createWindowsPreDocumentCrashSignatureTracker({
    isPackaged: app.isPackaged,
    platform: process.platform
  })
  let boundId: number | null = null
  const probe = (id: number): void => {
    if (app.isPackaged && isCurrentRecoveryMainWindow(id)) {
      void installedBundleRestart.onRendererFailure(() => isCurrentRecoveryMainWindow(id))
    }
  }
  const onErrorCode = (id: number, code: string): void => {
    if (isCurrentRecoveryMainWindow(id) && code !== 'ERR_ABORTED') {
      sig.recordLoadError(code)
      probe(id)
    }
  }
  const onLoaded = (id: number): void => {
    sig.recordLoadSucceeded()
    invalidateRecovery(id)
  }
  return {
    bindWindow: (id: number): void => {
      boundId = activeWebContentsId = id
    },
    dispose: invalidateRecovery,
    showExhaustedPrompt: (info: ExhaustedPromptInfo): Promise<void> =>
      showRendererRecoveryPrompt(info, () => sig.matchesExhaustedSignature(info.cause)),
    canRecoverRenderer: (): Promise<boolean> =>
      installedBundleRestart.canRecoverRenderer(
        () => boundId !== null && isCurrentRecoveryMainWindow(boundId)
      ),
    onUnplannedDeath: (
      details: Electron.RenderProcessGoneDetails,
      id: number,
      liveness: RendererLivenessAtDeath
    ): void => {
      sig.recordRendererDeath(details, liveness)
      probe(id)
    },
    onReloadOutcome: (id: number, status: 'loaded' | 'timeout' | 'failed', code?: string): void => {
      if (status === 'loaded' && isCurrentRecoveryMainWindow(id)) {
        onLoaded(id)
      } else if (status === 'failed' && code) {
        onErrorCode(id, code)
      }
    },
    wrapLoadObserver: (id: number, observer?: MainWindowLoadObserver): MainWindowLoadObserver => {
      let settled = false
      const once = (fn: () => void): void => {
        if (!settled) {
          settled = true
          fn()
        }
      }
      return {
        onLoaded: () =>
          once(() => {
            onLoaded(id)
            observer?.onLoaded?.()
          }),
        onError: (err) =>
          once(() => {
            observer?.onError?.(err)
            onErrorCode(id, mainWindowLoadErrorCode(err))
          })
      }
    }
  }
}

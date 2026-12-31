import { clipboard } from 'electron'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { loadMainWindow } from '../../window/createMainWindow'
import type { RendererRecoveryExhaustion } from '../../window/main-window/main-window-contracts'
import { probeRendererLaunchCapacity } from '../../window/renderer-recovery/renderer-launch-failure-probe'
import { presentRendererRecoveryPrompt } from '../../window/renderer-recovery/renderer-recovery-prompt'
import { mainProcessState as state } from '../main-process-state'
import { fullAppWindows, mainWindow } from '../../window/app-window-registry'
import { installedBundleRestart, isQuittingOrUpdating } from '../quit/installed-bundle-restart'
import { describeInstallDirAclPoison } from '../windows-install-permissions/windows-install-dir-acl-recovery'
import { quitFromUserCommand, showMessageBoxOnMainWindow } from './main-window-actions'

function restartForWindow({ webContentsId, launchState, dismiss }: RendererRecoveryExhaustion) {
  return {
    dismissIfStale: () => {
      if (
        state.isQuitting ||
        mainWindow()?.webContents.id !== webContentsId ||
        launchState?.() === 'recovered'
      ) {
        dismiss()
        return true
      }
      return false
    },
    available: () => {
      const contents = mainWindow()?.webContents
      return (
        !isQuittingOrUpdating() &&
        !installedBundleRestart.isRestarting() &&
        launchState?.() === 'exhausted' &&
        contents?.id === webContentsId &&
        contents.isCrashed() &&
        contents.getOSProcessId() === 0 &&
        fullAppWindows().length === 1
      )
    },
    run: async () => {
      await installedBundleRestart.requestRestart('renderer-launch-failed')
      // A vetoed quit releases the reload hold and can raise a fresh prompt.
      dismiss()
    }
  }
}

export async function showRendererRecoveryPrompt(
  recovery: RendererRecoveryExhaustion
): Promise<void> {
  const { details, recentRecoveryCount, cause: failure, retry, lowCommit } = recovery
  const availableCommitMB = lowCommit?.availableCommitMB
  // Losing the Linux renderer launcher can leave normal spawns working but every reload failing.
  const offerRestart =
    process.platform === 'linux' &&
    !state.isServeMode &&
    failure === 'launch-failed' &&
    details.exitCode === 1002
  const presentation = presentRendererRecoveryPrompt({
    recentRecoveryCount,
    ...(failure ? { failure } : {}),
    ...(availableCommitMB === undefined ? {} : { availableCommitMB }),
    isQuitting: () => state.isQuitting,
    diagnose: describeInstallDirAclPoison,
    probeLaunchCapacity: () => probeRendererLaunchCapacity(),
    ...(offerRestart ? { restart: restartForWindow(recovery) } : {}),
    showMessageBox: showMessageBoxOnMainWindow,
    copyToClipboard: (text) => clipboard.writeText(text),
    reload: () => {
      const window = mainWindow()
      if (!window) {
        return
      }
      recordDurableCrashBreadcrumb('renderer_recovery_manual_retry')
      // Keep the breaker open after manual retry; watchdog stalled retries so the default Reload cannot return users to a silent hang.
      if (retry) {
        retry()
        return
      }
      loadMainWindow(window)
    },
    quit: quitFromUserCommand
  })
  if (failure !== 'low-commit') {
    return presentation
  }
  try {
    await presentation
  } catch (error) {
    console.error('[window] Failed to show low-memory prompt:', error)
  } finally {
    // Quit can be vetoed after the renderer recovers beneath the dialog.
    recovery.dismiss()
  }
}

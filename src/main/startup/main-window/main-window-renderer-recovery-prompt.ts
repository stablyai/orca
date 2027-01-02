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

// Field logs show git and agents exiting 5 alongside Orca's own children; reloads never recovered.
const WINDOWS_CHILD_ENDED_EXIT_CODE = 5

function restartForWindow(
  { webContentsId, launchState, dismiss }: RendererRecoveryExhaustion,
  reason: 'renderer-crash-loop' | 'renderer-launch-failed'
) {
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
      await installedBundleRestart.requestRestart(reason)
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
  const launcherLost =
    process.platform === 'linux' &&
    !state.isServeMode &&
    failure === 'launch-failed' &&
    details.exitCode === 1002
  const childrenEnded =
    process.platform === 'win32' &&
    !state.isServeMode &&
    failure === 'crash-loop' &&
    details.reason === 'crashed' &&
    details.exitCode === WINDOWS_CHILD_ENDED_EXIT_CODE
  const presentation = presentRendererRecoveryPrompt({
    recentRecoveryCount,
    ...(failure ? { failure } : {}),
    ...(availableCommitMB === undefined ? {} : { availableCommitMB }),
    isQuitting: () => state.isQuitting,
    diagnose: describeInstallDirAclPoison,
    probeLaunchCapacity: () => probeRendererLaunchCapacity(),
    childrenEnded,
    ...(launcherLost || childrenEnded
      ? {
          restart: restartForWindow(
            recovery,
            childrenEnded ? 'renderer-crash-loop' : 'renderer-launch-failed'
          )
        }
      : {}),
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

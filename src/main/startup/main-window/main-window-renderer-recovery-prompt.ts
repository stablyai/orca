import { clipboard } from 'electron'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { loadMainWindow } from '../../window/createMainWindow'
import { probeRendererLaunchCapacity } from '../../window/renderer-recovery/renderer-launch-failure-probe'
import {
  presentRendererRecoveryPrompt,
  type RendererRecoveryPromptFailure
} from '../../window/renderer-recovery/renderer-recovery-prompt'
import { mainProcessState as state } from '../main-process-state'
import { mainWindow } from '../../window/app-window-registry'
import { describeInstallDirAclPoison } from '../windows-install-permissions/windows-install-dir-acl-recovery'
import { quitFromUserCommand, showMessageBoxOnMainWindow } from './main-window-actions'

// After automatic recovery stops, only main-process dialogs can offer retry/quit on a blank window.
export async function showRendererRecoveryPrompt(
  recentRecoveryCount: number,
  failure?: RendererRecoveryPromptFailure,
  retry?: () => void,
  availableCommitMB?: number
): Promise<void> {
  await presentRendererRecoveryPrompt({
    recentRecoveryCount,
    ...(failure ? { failure } : {}),
    ...(availableCommitMB === undefined ? {} : { availableCommitMB }),
    isQuitting: () => state.isQuitting,
    diagnose: describeInstallDirAclPoison,
    probeLaunchCapacity: () => probeRendererLaunchCapacity(),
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
}

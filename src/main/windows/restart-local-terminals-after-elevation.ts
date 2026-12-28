import { getWindowsAdministratorStatus } from './windows-administrator-status'
import { settledDaemonRestart } from '../daemon/providers/lifecycle/daemon-restart-state'
import {
  getHostDaemonLaunchSignal,
  isHostShuttingDown,
  isHostStoppingOrShuttingDown,
  isHostUninstallFenced,
  pendingHostQuitVeto,
  pendingHostUninstallValidation
} from '../host/host-shutdown-state'

type ConfirmRestart = () => Promise<boolean>

export async function restartLocalTerminalsAfterElevation(
  signal: AbortSignal,
  confirm: ConfirmRestart
): Promise<void> {
  if (signal.aborted || isHostShuttingDown() || (await getWindowsAdministratorStatus()) !== true) {
    return
  }
  const { restartDaemon } = await import('../daemon/providers/lifecycle/daemon-provider-restart')
  if (signal.aborted || deferElevatedRestart(signal, confirm)) {
    return
  }
  const launchSignal = getHostDaemonLaunchSignal()
  try {
    const result = await restartDaemon({ elevated: true })
    if (result.status !== 'confirmation-required' || !result.adopted || signal.aborted) {
      return
    }
    // A user decision can outlive the provider startup deadline.
    void confirm()
      .then(async (confirmed) => {
        if (confirmed && !launchSignal.aborted && !isHostStoppingOrShuttingDown()) {
          await restartDaemon({
            elevated: true,
            confirmedDaemon: result.adopted,
            confirmedRelay: result.adoptedRelay
          })
        }
      })
      .catch((error) => console.warn('[daemon] Confirmed administrator restart failed:', error))
  } catch (error) {
    if (!deferElevatedRestart(signal, confirm, launchSignal)) {
      throw error
    }
  }
}

function deferElevatedRestart(
  signal: AbortSignal,
  confirm: ConfirmRestart,
  launchSignal?: AbortSignal
): boolean {
  if (signal.aborted || isHostShuttingDown()) {
    return true
  }
  // Manual restart may itself be waiting for provider installation. Never hold the initializer open.
  const pending =
    pendingHostQuitVeto() ?? pendingHostUninstallValidation() ?? settledDaemonRestart()
  if (!pending && isHostUninstallFenced()) {
    return true
  }
  if (!pending && !launchSignal?.aborted) {
    return false
  }
  void Promise.resolve(pending)
    .then(() => restartLocalTerminalsAfterElevation(signal, confirm))
    .catch((error) => console.warn('[daemon] Elevated terminal restart failed:', error))
  return true
}

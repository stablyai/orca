import { getWindowsAdministratorStatus } from '../../windows/windows-administrator-status'
import { settledDaemonRestart } from '../../daemon/providers/lifecycle/daemon-restart-state'
import {
  getHostDaemonLaunchSignal,
  isHostShuttingDown,
  isHostStoppingOrShuttingDown,
  isHostUninstallFenced,
  pendingHostQuitVeto,
  pendingHostUninstallValidation
} from '../../host/host-shutdown-state'

type ConfirmRestart = () => Promise<boolean>

export async function restartLocalTerminalsAfterElevation(
  signal: AbortSignal,
  confirm: ConfirmRestart,
  onBeforeDaemonStart?: () => void
): Promise<void> {
  if (signal.aborted || isHostShuttingDown() || (await getWindowsAdministratorStatus()) !== true) {
    return
  }
  const { restartDaemon } = await import('../../daemon/providers/lifecycle/daemon-provider-restart')
  const retry = () => restartLocalTerminalsAfterElevation(signal, confirm, onBeforeDaemonStart)
  if (signal.aborted || deferElevatedRestart(signal, retry)) {
    return
  }
  const launchSignal = getHostDaemonLaunchSignal()
  try {
    const result = await restartDaemon({ elevated: true, onBeforeDaemonStart })
    if (result.status !== 'confirmation-required' || !result.adopted || signal.aborted) {
      return
    }
    // A user decision can outlive the provider startup deadline.
    void confirm()
      .then(async (confirmed) => {
        if (confirmed && !launchSignal.aborted && !isHostStoppingOrShuttingDown()) {
          await restartDaemon({
            elevated: true,
            onBeforeDaemonStart,
            confirmedDaemon: result.adopted,
            confirmedRelay: result.adoptedRelay
          })
        }
      })
      .catch((error) => console.warn('[daemon] Confirmed administrator restart failed:', error))
  } catch (error) {
    if (!deferElevatedRestart(signal, retry, launchSignal)) {
      throw error
    }
  }
}

function deferElevatedRestart(
  signal: AbortSignal,
  retry: () => Promise<void>,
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
    .then(retry)
    .catch((error) => console.warn('[daemon] Elevated terminal restart failed:', error))
  return true
}

import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { unwrapIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { isWslHostsSettingOn } from '../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { addWslHostDistro } from '../sidebar/host-admission/wsl/add-wsl-host-distro'
import { wslHostAddRefusalMessage } from '../sidebar/host-admission/wsl/wsl-host-failure-text'
import { runWslDistroAsHost } from '../sidebar/project-admission/host-selection/wsl-host-offer-actions'
import { openWslMoveDialogFor } from './wsl-move-entry'
import { findWslHostForDistro } from './wsl-move-scope-rows'

function failureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return unwrapIpcErrorMessage(message) ?? message
}

/**
 * Opens the existing move for the distro; a distro with no host yet is added first, as the add
 * offer does. Every failure ends in a toast, so a click never does nothing visible.
 */
export async function moveWslBridgeDistro(distro: string): Promise<void> {
  try {
    if (!findWslHostForDistro(useAppStore.getState().runtimeEnvironments, distro)) {
      // The user's click is what may start it, as with the add-project offer's "Run as host".
      const refusal = await runWslDistroAsHost(distro, {
        readWslHostsSetting: () => isWslHostsSettingOn(useAppStore.getState().settings),
        updateSettings: (updates) => useAppStore.getState().updateSettingsOrThrow(updates),
        addWslHost: addWslHostDistro
      })
      if (refusal) {
        toast.error(wslHostAddRefusalMessage(refusal))
        return
      }
    }
    openWslMoveDialogFor(distro)
  } catch (error) {
    // WSL itself can throw here (e.g. E_UNEXPECTED); main's error text is the useful part.
    toast.error(
      translate('wslMove.bridgePrompt.moveFailed', "Couldn't set up the {{distro}} host.", {
        distro
      }),
      { description: failureReason(error) }
    )
  }
}

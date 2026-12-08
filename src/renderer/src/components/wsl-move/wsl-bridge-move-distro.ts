import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { isWslHostsSettingOn } from '../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { addWslHostDistro } from '../sidebar/host-admission/wsl/add-wsl-host-distro'
import { wslHostAddRefusalMessage } from '../sidebar/host-admission/wsl/wsl-host-failure-text'
import { runWslDistroAsHost } from '../sidebar/project-admission/host-selection/wsl-host-offer-actions'
import { openWslMoveDialogFor } from './wsl-move-entry'
import { findWslHostForDistro } from './wsl-move-scope-rows'

/** Opens the existing move for the distro; a distro with no host yet is added first, as the add offer does. */
export async function moveWslBridgeDistro(distro: string): Promise<void> {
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
}

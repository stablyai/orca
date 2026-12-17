import { ipcMain } from 'electron'
import {
  isRepairableWithAccessLink,
  redactRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  renameEnvironment,
  resolveEnvironment
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { assertWslHostReachable } from '../../../wsl/host-lifecycle/wsl-host-gate'

export function registerRuntimeEnvironmentRenameHandler(getUserDataPath: () => string): void {
  ipcMain.handle(
    'runtimeEnvironments:rename',
    async (
      _event,
      args: { selector: string; name: string }
    ): Promise<PublicKnownRuntimeEnvironment> => {
      if (
        typeof args?.selector !== 'string' ||
        !args.selector.trim() ||
        typeof args.name !== 'string'
      ) {
        throw new Error('A server selector and name are required.')
      }
      const { selector, name } = args
      const root = getUserDataPath()
      const environment = await resolveEnvironment(root, selector)
      assertWslHostReachable(environment)
      if (!isRepairableWithAccessLink(environment)) {
        throw new Error('Only paired Remote Orca Servers can be renamed here.')
      }
      return redactRuntimeEnvironment(await renameEnvironment(root, environment.id, { name }))
    }
  )
}

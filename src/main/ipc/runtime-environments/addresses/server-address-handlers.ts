import { ipcMain } from 'electron'
import type { RuntimeEnvironmentAddressChange } from '../../../../shared/remote-runtime/host-catalog/runtime-environment-addresses'
import { changeServerAddresses, getServerAddresses } from './server-addresses'

export function registerServerAddressHandlers(): void {
  ipcMain.handle('runtimeEnvironments:getAddresses', (_event, args: { selector: string }) =>
    getServerAddresses(args.selector)
  )
  ipcMain.handle(
    'runtimeEnvironments:changeAddresses',
    (_event, args: { selector: string; change: RuntimeEnvironmentAddressChange }) =>
      changeServerAddresses(args.selector, args.change)
  )
}

import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { WSL_CONFIRM_UNREGISTERED_DISTRO_CHANNEL } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-installed-refusal'

/**
 * A terminal saw wsl.exe refuse its distro as not registered. The process that owns the distro list,
 * not the window, decides: the distro is forgotten only when the registry confirms it gone, so no
 * renderer can hide one.
 */
export function registerWslDistroUnregisteredHandler(ipc: IpcHandleRegistrar): void {
  ipc.handle(WSL_CONFIRM_UNREGISTERED_DISTRO_CHANNEL, async (_event, distro: unknown) => {
    if (typeof distro !== 'string' || !distro.trim()) {
      return false
    }
    const { confirmUnregisteredWslDistro } =
      await import('../../wsl/discovery/wsl-distro-registration-check')
    return confirmUnregisteredWslDistro(distro)
  })
}

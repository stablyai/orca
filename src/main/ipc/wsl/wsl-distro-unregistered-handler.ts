import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { WSL_CONFIRM_UNREGISTERED_DISTRO_CHANNEL } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-installed-refusal'
import { createCoalescingKeyedRunner } from '#shared/concurrency/coalescing-keyed-runner'
import type { WslDistroRegistrations } from '../../wsl/discovery/wsl-distro-registry-id'

// Panes that ask together share a read, never one that began before they asked.
const shareNextRead = createCoalescingKeyedRunner<WslDistroRegistrations | null>()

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
    const [{ confirmUnregisteredWslDistro }, { readWslDistroRegistrations }] = await Promise.all([
      import('../../wsl/discovery/wsl-distro-registration-check'),
      import('../../wsl/discovery/wsl-distro-registry-id')
    ])
    // Reads now, because the distro may be registered again since the last shared read. Not kept:
    // background scans would reuse this answer after a re-import and start the stopped distro.
    return confirmUnregisteredWslDistro(distro, () =>
      shareNextRead('registry', 'registry', readWslDistroRegistrations)
    )
  })
}

import {
  isRemoteAccessDisabledByPolicy,
  remoteAccessDisabledError
} from '../../../../shared/remote-runtime/remote-access-policy'
import type { DeviceEntry } from './pairing/device-entry'
import { hostsRuntimeChildren } from './pairing/wsl-orcad-runtime-children'
import { runsOnWslKernel } from './wsl-kernel'

// Environment variables alone would let any user reopen a listener on an ordinary Linux host.
function servesOwnDesktop(): boolean {
  return hostsRuntimeChildren() && runsOnWslKernel()
}

/** Under the policy a WSL host still serves the desktop that launched it, over loopback; any other host serves no one. */
export function listensForClients(): boolean {
  return !isRemoteAccessDisabledByPolicy() || servesOwnDesktop()
}

export function assertListensForClients(): void {
  if (!listensForClients()) {
    throw remoteAccessDisabledError()
  }
}

/** Under the policy no phone signs in, even where a WSL host listens for its desktop. */
export function mayDeviceSignIn(device: Pick<DeviceEntry, 'scope' | 'parentDeviceId'>): boolean {
  return (
    !isRemoteAccessDisabledByPolicy() ||
    (servesOwnDesktop() && device.scope === 'runtime' && device.parentDeviceId === undefined)
  )
}

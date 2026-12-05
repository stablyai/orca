import type { RpcDispatchStreamingOptions } from '../../dispatch/dispatcher-stream-options'
import type { AuthenticatedMobileSocket } from '../../mobile/mobile-socket-wiring'
import { mayMintDelegatedDevices } from './delegated-mobile-devices'
import type { DeviceEntry } from './device-entry'

type DelegatedDevicesContext = NonNullable<RpcDispatchStreamingOptions['delegatedMobileDevices']>

/** Only a desktop app's own top-level pairing manages children: never a browser tab (an upgrade
 *  Origin), a session-only key or a relayed child, so none can mint itself bearer tokens. */
export function delegatedDevicesContext(
  device: DeviceEntry,
  socket: AuthenticatedMobileSocket | undefined,
  sync: DelegatedDevicesContext['sync']
): DelegatedDevicesContext | undefined {
  const transport = socket?.transport
  const browser = transport?.transport === 'direct' && transport.hasUpgradeOrigin === true
  return !browser && mayMintDelegatedDevices(device) ? { sync } : undefined
}

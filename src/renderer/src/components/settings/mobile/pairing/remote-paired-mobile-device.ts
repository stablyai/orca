import type { PairedDesktopMobileDevice } from '../../../../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'
import type { PairedMobileDevice } from '../../../mobile/paired-mobile-devices'

/** A phone a remote host lists, as the Paired Devices section shows it. */
export function toPairedMobileDevice(device: PairedDesktopMobileDevice): PairedMobileDevice {
  return {
    deviceId: device.deviceId,
    name: device.name,
    pairedAt: device.pairedAt,
    lastSeenAt: device.lastSeenAt ?? 0,
    ...(device.identity ? { identity: device.identity } : {})
  }
}

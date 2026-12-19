import { withPairedParent, type DeviceEntry } from '../../rpc/server/pairing/device-entry'
import { deviceTokenHashOf } from '../../rpc/server/pairing/device-token-hash'

export type LiveActivityDeviceBinding = {
  deviceId: string
  credentialRevision: number
  credentialKind: DeviceEntry['credentialKind']
  credential: string | undefined
}

export function liveActivityDeviceBinding(device: DeviceEntry): LiveActivityDeviceBinding {
  return {
    deviceId: device.deviceId,
    credentialRevision: device.credentialRevision ?? 0,
    credentialKind: device.credentialKind,
    credential:
      device.credentialKind === 'device-key' ? device.devicePublicKeyB64 : deviceTokenHashOf(device)
  }
}

export function findLiveActivityDevice(
  devices: readonly DeviceEntry[],
  binding: LiveActivityDeviceBinding
): DeviceEntry | null {
  const device = devices.find((entry) => entry.deviceId === binding.deviceId)
  if (!device || binding.credential === undefined) {
    return null
  }
  const current = liveActivityDeviceBinding(device)
  return current.credentialRevision === binding.credentialRevision &&
    current.credentialKind === binding.credentialKind &&
    current.credential === binding.credential
    ? withPairedParent(device, devices)
    : null
}

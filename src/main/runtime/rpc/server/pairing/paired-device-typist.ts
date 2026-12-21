import type { DeviceEntry, DeviceOrcaAccount, PairedDeviceTypist } from './device-entry'

/** Who typed a device's messages: a desktop's claim on the sending connection (several desktops can
 *  share one row), or a phone's through the installation that relays it or minted its pairing, as
 *  that installation claims now. Never a row's last claim, which may be another desktop's. Names the
 *  computer, and the phone when the message came from one. */
export function pairedDeviceTypistOf(
  deviceId: string,
  getDevice: (deviceId: string) => DeviceEntry | null,
  connectionClaim: DeviceOrcaAccount | null,
  claimOfInstance: (ownerDeviceId: string, clientInstanceId: string) => DeviceOrcaAccount | null
): PairedDeviceTypist | null {
  const device = getDevice(deviceId)
  if (!device) {
    return null
  }
  if (device.scope !== 'mobile') {
    return connectionClaim ? withComputer(connectionClaim, device) : null
  }
  // A device-key fork may predate the fork copying its creator, so read the lineage's.
  const lineage = deviceLineage(deviceId, getDevice).devices
  const ownerId = lineage.find((entry) => entry.parentDeviceId ?? entry.createdByDeviceId)
  let owner = ownerId ? getDevice((ownerId.parentDeviceId ?? ownerId.createdByDeviceId)!) : null
  let origin = lineage.find((entry) => entry.originClientInstanceId)?.originClientInstanceId
  // A phone's own pairing, minted through its relayed row, speaks for that row's desktop.
  const mintedThroughRelay = owner?.scope === 'mobile' && owner.parentDeviceId !== undefined
  if (mintedThroughRelay && owner?.parentDeviceId) {
    origin ??= owner.originClientInstanceId
    owner = getDevice(owner.parentDeviceId)
  }
  const claim = owner && origin ? claimOfInstance(owner.deviceId, origin) : null
  if (!owner || !claim) {
    return null
  }
  const account = withComputer(claim, owner)
  const phone = phoneNameOf(device, account.computer, mintedThroughRelay)
  return { ...account, ...(phone ? { phone } : {}) }
}

/** The device and each row it was forked from, nearest first; `complete` is false when an ancestor is
 *  missing or the chain loops. */
export function deviceLineage(
  deviceId: string,
  getDevice: (deviceId: string) => DeviceEntry | null
): { devices: DeviceEntry[]; complete: boolean } {
  const devices: DeviceEntry[] = []
  const seen = new Set<string>()
  let next: string | undefined = deviceId
  while (next !== undefined) {
    const device: DeviceEntry | null = seen.has(next) ? null : getDevice(next)
    if (!device) {
      return { devices, complete: false }
    }
    seen.add(next)
    devices.push(device)
    next = device.forkedFrom
  }
  return { devices, complete: true }
}

/** A phone paired straight to this host: mobile, no creating or parent desktop on any row of its
 *  lineage, whole lineage present, and no share device among them. */
export function isDirectlyPairedPhone(
  deviceId: string,
  getDevice: (deviceId: string) => DeviceEntry | null,
  isShareDevice: (deviceId: string) => boolean
): boolean {
  const { devices, complete } = deviceLineage(deviceId, getDevice)
  return (
    complete &&
    devices[0]?.scope === 'mobile' &&
    devices.every(
      (entry) => !entry.parentDeviceId && !entry.createdByDeviceId && !isShareDevice(entry.deviceId)
    )
  )
}

// Pairing names desktops "Runtime <date>" or "CLI <date>", which say nothing about the computer.
const DATED_PAIRING_NAME = /^(Runtime|CLI) \d/

function withComputer(account: DeviceOrcaAccount, device: DeviceEntry): DeviceOrcaAccount {
  const computer =
    account.computer || (DATED_PAIRING_NAME.test(device.name) ? undefined : device.name)
  return { id: account.id, name: account.name, ...(computer ? { computer } : {}) }
}

// A relayed phone's row reads "<phone> via <its computer>", named by the relay from its own machine
// name, which may differ from the claim's computer (an older relay declares none); keep the phone.
function phoneNameOf(
  device: DeviceEntry,
  computer: string | undefined,
  mintedThroughRelay: boolean
): string | undefined {
  const exact = computer ? ` via ${computer}` : null
  const relayed = device.parentDeviceId !== undefined || mintedThroughRelay
  const name =
    relayed && exact && device.name.endsWith(exact)
      ? device.name.slice(0, -exact.length)
      : relayed && device.name.lastIndexOf(' via ') > 0
        ? device.name.slice(0, device.name.lastIndexOf(' via '))
        : device.name
  return name.trim() || undefined
}

export function sameOrcaAccount(
  left: DeviceOrcaAccount | null | undefined,
  right: DeviceOrcaAccount | null | undefined
): boolean {
  return left?.id === right?.id && left?.name === right?.name && left?.computer === right?.computer
}

import {
  isVirtualBridgeInterface,
  selectAutoAdvertisedPairingAddress,
  type PairingNetworkInterface
} from '../../../../../shared/remote-runtime/pairing/pairing-address-auto-selection'
import type { PairingInterfaceChoice } from '../../../../../shared/remote-runtime/pairing/pairing-interface-settings'

export function readSavedPairingInterface(saved: unknown): PairingInterfaceChoice | null {
  if (typeof saved !== 'object' || saved === null || !('name' in saved) || !('address' in saved)) {
    return null
  }
  const { name, address } = saved
  return typeof name === 'string' && typeof address === 'string' && address
    ? { name, address }
    : null
}

/**
 * The saved adapter as discovered now: by address, else by name after a renumber; undefined while
 * unlisted. Tunnel names (utunN, tun0) are reused by unrelated VPNs, so tunnels match by address only.
 */
export function findSavedPairingInterface(
  saved: PairingInterfaceChoice | null,
  interfaces: readonly PairingNetworkInterface[]
): PairingNetworkInterface | undefined {
  if (!saved) {
    return undefined
  }
  return (
    interfaces.find((iface) => iface.address === saved.address) ??
    interfaces.find((iface) => iface.name === saved.name && !iface.tunnel)
  )
}

export function selectRefreshedNetworkAddress(
  currentAddress: string | undefined,
  interfaces: readonly PairingNetworkInterface[],
  // Preserve explicitly manual addresses through refresh instead of snapping to discovered tailnet/LAN defaults.
  currentAddressIsManual: boolean = false,
  currentAddressWasExplicitlySelected: boolean = false
): string | undefined {
  // Transient discovery failure must preserve deliberate user choices.
  if (interfaces.length === 0) {
    return currentAddressIsManual || currentAddressWasExplicitlySelected
      ? currentAddress
      : undefined
  }
  if (currentAddressIsManual) {
    return currentAddress
  }
  const currentInterface = interfaces.find((iface) => iface.address === currentAddress)
  if (
    currentInterface &&
    (currentAddressWasExplicitlySelected ||
      (!currentInterface.tunnel &&
        !isVirtualBridgeInterface(currentInterface.name, currentInterface.hasDefaultRoute)))
  ) {
    return currentAddress
  }
  // Share main’s default so picker/QR agree; bridge-only hosts omit direct addresses and pair through Relay.
  return selectAutoAdvertisedPairingAddress(interfaces)
}

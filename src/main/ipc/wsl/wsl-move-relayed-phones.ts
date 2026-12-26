/**
 * Phones that reach this computer through another one the user paired. That computer offers them
 * only its own saved hosts, so a project moved to this computer's WSL host disappears from them.
 */
import type { DeviceEntry } from '../../runtime/rpc/server/pairing/device-entry'
import type { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import type { WslMovePresence } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'

/** Rows go only when a computer unpairs; a phone not seen this long no longer counts. */
export const RELAYED_PHONE_COUNTS_FOR_MS = 30 * 24 * 60 * 60_000

export type RelayedPhoneRegistry = Pick<DeviceRegistry, 'getDevice' | 'isReadable' | 'listDevices'>

/** Decided per phone, so one whose computer can show it WSL hosts can be exempted here. */
function losesMovedProjects(
  device: DeviceEntry,
  registry: Pick<RelayedPhoneRegistry, 'getDevice'>,
  now: number
): boolean {
  return (
    device.scope === 'mobile' &&
    device.parentDeviceId !== undefined &&
    registry.getDevice(device.parentDeviceId) !== null &&
    now - device.lastSeenAt < RELAYED_PHONE_COUNTS_FOR_MS
  )
}

/** Why Orca's own move must wait for such a phone, or null when none is left out. */
export function relayedPhoneHold(
  /** Null until the pairing server has loaded it, or when it could not. */
  registry: RelayedPhoneRegistry | null,
  now: number
): Extract<WslMovePresence, 'relayed-phone' | 'relayed-phone-unreadable'> | null {
  if (registry?.listDevices().some((device) => losesMovedProjects(device, registry, now))) {
    return 'relayed-phone'
  }
  return registry?.isReadable() ? null : 'relayed-phone-unreadable'
}

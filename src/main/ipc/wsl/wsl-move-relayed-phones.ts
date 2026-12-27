/**
 * Phones that reach this computer through another one the user paired. That computer offers them
 * only its own saved hosts, so a project moved to this computer's WSL host disappears from them.
 */
import type { DeviceEntry } from '../../runtime/rpc/server/pairing/device-entry'
import type { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import type { PhoneHoldStart } from './wsl-move-phone-hold-start'
import type { WslMovePresence } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'

/** Rows go only when a computer unpairs; a phone not seen this long no longer counts. */
export const RELAYED_PHONE_COUNTS_FOR_MS = 30 * 24 * 60 * 60_000

export type RelayedPhoneRegistry = Pick<DeviceRegistry, 'getDevice' | 'isReadable' | 'listDevices'>

/** Decided per phone, so one whose computer can show it WSL hosts can be exempted here. */
function losesMovedProjects(
  device: DeviceEntry,
  registry: Pick<RelayedPhoneRegistry, 'getDevice'>
): boolean {
  return (
    device.scope === 'mobile' &&
    device.parentDeviceId !== undefined &&
    registry.getDevice(device.parentDeviceId) !== null
  )
}

const UNREADABLE = 'unreadable'

/** Why Orca's own move must wait for such a phone, or null when none is left out. */
export function relayedPhoneHold(
  /** Null until the pairing server has loaded it, or when it could not. */
  registry: RelayedPhoneRegistry | null,
  now: number,
  holdStart: Pick<PhoneHoldStart, 'since'>
): Extract<WslMovePresence, 'relayed-phone' | 'relayed-phone-unreadable'> | null {
  const phones = registry?.listDevices().filter((device) => losesMovedProjects(device, registry))
  // A clock that was ahead dated these; they count from when that was first noticed.
  const ahead = (phones ?? []).filter(({ lastSeenAt }) => lastSeenAt > now).map(datedAhead)
  const unreadable = !registry?.isReadable()
  const since = holdStart.since(unreadable ? [...ahead, UNREADABLE] : ahead, now, unreadable)
  const recent = (time: number): boolean => now - time < RELAYED_PHONE_COUNTS_FOR_MS
  if (
    phones?.some((phone) =>
      recent(phone.lastSeenAt > now ? since(datedAhead(phone)) : phone.lastSeenAt)
    )
  ) {
    return 'relayed-phone'
  }
  return unreadable && recent(since(UNREADABLE)) ? 'relayed-phone-unreadable' : null
}

const datedAhead = ({ deviceId, lastSeenAt }: DeviceEntry): string => `${deviceId}@${lastSeenAt}`

import { sharedHostPhoneGrants } from '../../../../bots/shared-with-me/runtime-environment-shared-hosts'
import type { ClientSockets } from '../client-sockets'
import { isSupersededMobileTokenRow, type DeviceEntry } from './device-entry'
import type { HostPairingIdentity } from './host-pairing-identity'
import type { RelayPairingLink } from './relay-pairing-link'
import type { RevokedCredentialCleanup } from './revoked-credential-cleanup'

type PairedDeviceRemovalHost = {
  identity: Pick<HostPairingIdentity, 'deviceRegistry'>
  credentials: Pick<RevokedCredentialCleanup, 'queueRelayRevoke' | 'queuePushUnregister'>
  relayPairing: Pick<RelayPairingLink, 'demandChanged'>
  sockets: Pick<ClientSockets, 'terminateDevice'>
  forgetNavigationState: (deviceId: string) => void
  /** Settles what only a paired computer leaves behind: its agents' asks and its browser tabs. */
  forgetPairedComputer: (device: DeviceEntry) => void
}

/** Unpairs devices: each goes with everything paired through it, and is cut off at once. */
export class PairedDeviceRemoval {
  constructor(private readonly host: PairedDeviceRemovalHost) {}

  /** False when a Relay revoke could not be saved: nothing is removed then. */
  readonly remove = (roots: readonly DeviceEntry[]): boolean => {
    const registry = this.host.identity.deviceRegistry
    if (!registry || roots.length === 0) {
      return registry !== null
    }
    const allDevices = registry.listDevices({ fresh: true })
    const childrenByDeviceId = new Map<string, DeviceEntry[]>()
    for (const device of allDevices) {
      for (const parent of [device.parentDeviceId, device.forkedFrom, device.createdByDeviceId]) {
        if (parent !== undefined) {
          const children = childrenByDeviceId.get(parent)
          if (children) {
            children.push(device)
          } else {
            childrenByDeviceId.set(parent, [device])
          }
        }
      }
    }
    const plan: DeviceEntry[] = []
    const revokedIds = new Set<string>()
    const remaining = [...roots]
    const expandRevocations = (): void => {
      for (let index = 0; index < remaining.length; index++) {
        const device = remaining[index]
        if (!revokedIds.has(device.deviceId)) {
          revokedIds.add(device.deviceId)
          plan.push(device)
          for (const child of childrenByDeviceId.get(device.deviceId) ?? []) {
            remaining.push(child)
          }
        }
      }
    }
    expandRevocations()
    // Hidden mobile bearer anchors have no separate UI row; revoking their last fork cleans up the anchor, Relay binding, and push registration.
    for (const device of allDevices) {
      if (
        !revokedIds.has(device.deviceId) &&
        isSupersededMobileTokenRow(device, allDevices) &&
        allDevices
          .filter(
            (candidate) =>
              candidate.scope === 'mobile' &&
              candidate.credentialKind === 'device-key' &&
              candidate.ephemeral !== true &&
              candidate.forkedFrom === device.deviceId
          )
          .every((fork) => revokedIds.has(fork.deviceId))
      ) {
        remaining.push(device)
        expandRevocations()
      }
    }
    // Keep cleanup facts in the registry if the Relay outbox cannot accept the revoke.
    for (const device of plan) {
      // Any device Relay admits (a phone, or a computer paired over Relay) loses its credential there.
      if (device.relayBinding && !this.host.credentials.queueRelayRevoke(device.relayBinding)) {
        return false
      }
      if (device.scope === 'mobile') {
        const { deviceId } = device
        this.host.credentials.queuePushUnregister(deviceId, device.pushRegistration?.registrationId)
        // Its keys to agents shared with this computer's account end on their hosts too.
        void sharedHostPhoneGrants().then((phones) => phones?.forgetPhone(deviceId))
      }
    }
    registry.removeDevices(revokedIds)
    for (const deviceId of revokedIds) {
      this.host.sockets.terminateDevice(deviceId)
    }
    for (const device of plan) {
      const { deviceId } = device
      if (device.scope === 'mobile' || device.relayBinding) {
        this.host.relayPairing.demandChanged()
      }
      this.host.forgetNavigationState(deviceId)
      if (device.scope === 'runtime') {
        this.host.forgetPairedComputer(device)
      }
    }
    return true
  }
}

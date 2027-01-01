import {
  isTestRelayRuntimeDevice,
  runtimeRelayPairingTestSwitchOn
} from '#shared/remote-runtime/pairing/runtime-relay-endpoint'
import { sameRelayAccount } from '../../../mobile-cloud-relay/authentication/relay-auth-identity'
import type { RelayDeviceBinding } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { HostPairingIdentity } from './host-pairing-identity'
import type { RelayPairingLink } from './relay-pairing-link'
import type { RevokedCredentialCleanup } from './revoked-credential-cleanup'

/** Which devices sign in through Orca Relay, and the Relay credential each one holds. */
export class RelayDeviceBindings {
  constructor(
    private readonly host: {
      identity: Pick<HostPairingIdentity, 'deviceRegistry' | 'botShareDevices'>
      credentials: Pick<RevokedCredentialCleanup, 'queueRelayRevoke'>
      relayPairing: Pick<RelayPairingLink, 'demandChanged'>
    }
  ) {}

  /** A device that signs in through Relay on its own: a phone, or a teammate's share device. */
  isRelayClient(deviceId: string): boolean {
    const device = this.host.identity.deviceRegistry?.getDevice(deviceId)
    return (
      device?.scope === 'mobile' ||
      isTestRelayRuntimeDevice(device) ||
      (this.host.identity.botShareDevices?.get(deviceId) ?? null) !== null
    )
  }

  /** Binds a phone or share device to its Relay credential, in whichever store holds it. */
  async bind(deviceId: string, binding: RelayDeviceBinding): Promise<boolean> {
    const share = this.host.identity.botShareDevices?.get(deviceId) ?? null
    const phone = share ? null : this.host.identity.deviceRegistry?.getDevice(deviceId)
    const current =
      share ??
      (phone?.scope === 'mobile' &&
      this.host.identity.deviceRegistry?.getMobilePairingConnectionMode(deviceId) !== 'local-only'
        ? phone
        : null) ??
      // Test-only: a paired desktop takes a Relay binding in a dev build (runtime-relay-endpoint.ts).
      (phone?.scope === 'runtime' && runtimeRelayPairingTestSwitchOn() ? phone : null)
    if (!current) {
      return false
    }
    // Switching account/host must durably revoke the old cloud credential family even while that account is offline.
    if (
      current.relayBinding &&
      (current.relayBinding.relayHostId !== binding.relayHostId ||
        !sameRelayAccount(current.relayBinding.ownerIdentityKey, binding.ownerIdentityKey)) &&
      !this.host.credentials.queueRelayRevoke(current.relayBinding)
    ) {
      return false
    }
    const updated =
      (share
        ? await this.host.identity.botShareDevices?.setRelayBinding(deviceId, binding)
        : this.host.identity.deviceRegistry?.setRelayBinding(deviceId, binding)) ?? false
    if (updated) {
      this.host.relayPairing.demandChanged()
    }
    return updated
  }
}

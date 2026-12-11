import { isTestRelayRuntimeDevice } from '../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import type { DeviceRegistry } from '../../rpc/server/pairing/device-registry'
import type { RelayDeviceBinding, RelayRevokeOutbox } from '../pairing/relay-revoke-outbox'

type RelayDemandLedgerOptions = {
  deviceRegistry: DeviceRegistry
  // Teammates reach a shared bot through Relay alone, so their devices keep it up like phones.
  botShareDevices?: () => readonly { relayBinding?: RelayDeviceBinding }[]
  revokeOutbox: RelayRevokeOutbox
  relayHostId: string
  now?: () => number
}

export class RelayDemandLedger {
  private readonly options: RelayDemandLedgerOptions
  private readonly transientRefs = new Map<string, number>()

  constructor(options: RelayDemandLedgerOptions) {
    this.options = options
  }

  acquireTransient(key: string): () => void {
    this.transientRefs.set(key, (this.transientRefs.get(key) ?? 0) + 1)
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      const count = this.transientRefs.get(key) ?? 0
      if (count <= 1) {
        this.transientRefs.delete(key)
      } else {
        this.transientRefs.set(key, count - 1)
      }
    }
  }

  hasAnyDemand(): boolean {
    if (this.transientRefs.size > 0 || this.options.revokeOutbox.hasPending?.() === true) {
      return true
    }
    const now = (this.options.now ?? Date.now)()
    return this.relayClients().some(({ relayBinding: binding }) => {
      if (!binding || binding.relayHostId !== this.options.relayHostId) {
        return false
      }
      return binding.inviteExpiresAt === undefined || binding.inviteExpiresAt > now
    })
  }

  hasDemand(ownerIdentityKey: string): boolean {
    if (this.transientRefs.size > 0) {
      return true
    }
    if (this.options.revokeOutbox.pendingFor(ownerIdentityKey, this.options.relayHostId).length) {
      return true
    }
    const now = (this.options.now ?? Date.now)()
    return this.relayClients().some(({ relayBinding: binding }) => {
      if (
        !binding ||
        binding.ownerIdentityKey !== ownerIdentityKey ||
        binding.relayHostId !== this.options.relayHostId
      ) {
        return false
      }
      // E2EE marks seen before install; only durable credential install removes invite expiry and grants standing demand.
      return binding.inviteExpiresAt === undefined || binding.inviteExpiresAt > now
    })
  }

  /** Phones and teammates' share devices: what reaches this host through Relay. */
  private relayClients(): readonly { relayBinding?: RelayDeviceBinding }[] {
    return [
      ...this.options.deviceRegistry
        .listDevices()
        .filter((device) => device.scope === 'mobile' || isTestRelayRuntimeDevice(device)),
      ...(this.options.botShareDevices?.() ?? [])
    ]
  }

  nextPendingExpiry(): number | null {
    const now = (this.options.now ?? Date.now)()
    let next: number | null = null
    for (const device of [
      ...this.options.deviceRegistry.listDevices(),
      ...(this.options.botShareDevices?.() ?? [])
    ]) {
      const expiresAt = device.relayBinding?.inviteExpiresAt
      if (expiresAt && expiresAt > now && (next === null || expiresAt < next)) {
        next = expiresAt
      }
    }
    return next
  }
}

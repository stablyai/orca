import { RelaySessionBroker } from './session-lifecycle/relay-session-broker'
import type { RelayRevokeOutbox, RelayRevokeOutboxItem } from './pairing/relay-revoke-outbox'

/** Sends queued device revokes to the relay server that issued their binding. */
export class RelayRevokeFlusher {
  constructor(
    private readonly outbox: RelayRevokeOutbox,
    private readonly relayDirectorUrl: string,
    private readonly onRevoked: () => void
  ) {}

  flushQueued(broker: unknown, item: RelayRevokeOutboxItem): void {
    if (
      (!item.relayDirectorUrl || item.relayDirectorUrl === this.relayDirectorUrl) &&
      broker instanceof RelaySessionBroker &&
      broker.hostId === item.relayHostId &&
      broker.ownerIdentityKey === item.ownerIdentityKey
    ) {
      void this.flush(broker, item)
    }
  }

  async flushPending(broker: RelaySessionBroker): Promise<void> {
    const { ownerIdentityKey, hostId } = broker
    for (const item of this.outbox.pendingFor(ownerIdentityKey, hostId, this.relayDirectorUrl)) {
      await this.flush(broker, item)
    }
  }

  private async flush(broker: RelaySessionBroker, item: RelayRevokeOutboxItem): Promise<void> {
    try {
      await broker.revokeDevice(item.relayDeviceId, item.reqId)
      this.outbox.remove(item.reqId)
      this.onRevoked()
    } catch {
      // Durable revoke reqId survives reconnect; remote retry must not delay local revocation.
    }
  }
}

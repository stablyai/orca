import type { DaemonClient } from '../daemon/transport/client/daemon-client'

/** Which daemon start each bound relay lives on, and what to do once another one answers. */
export class ProviderRelayHostTracker {
  /** Relay ID to its daemon's `launchNonce`; a daemon that sends none is never judged replaced. */
  private readonly owners = new Map<string, string>()
  /** The client forgets its daemon's identity on disconnect, before telling us; a reattach compares against this. */
  private lastDaemonPid: number | null = null

  constructor(private readonly client: DaemonClient) {}

  get daemonPid(): number | null {
    return (this.lastDaemonPid = this.client.getDaemonIdentity()?.pid ?? this.lastDaemonPid)
  }

  bind(relayId: string): string | undefined {
    const identity = this.client.getDaemonIdentity()
    this.lastDaemonPid = identity?.pid ?? this.lastDaemonPid
    this.release(relayId)
    if (identity?.launchNonce) {
      this.owners.set(relayId, identity.launchNonce)
    }
    return identity?.launchNonce
  }

  release(relayId: string): void {
    this.owners.delete(relayId)
  }

  /** An explicit disconnect starts no reattach, so only the next hello shows a relay's daemon was replaced. */
  watch(sinks: ReadonlyMap<string, { hostStopped: () => void }>): () => void {
    return this.client.connectedListeners.add(() => {
      const instance = this.client.getDaemonIdentity()?.launchNonce
      for (const [relayId, owner] of this.owners) {
        if (instance && owner !== instance) {
          sinks.get(relayId)?.hostStopped()
        }
      }
    })
  }
}

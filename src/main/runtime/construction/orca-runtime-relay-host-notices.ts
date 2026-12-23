// The runtime layer that tells phones what a desktop relays changed, so they re-read instead of polling.
import { OrcaRuntimeWithWorkspaceTabObservers } from './orca-runtime-workspace-tab-observers'
import type { RuntimeStore } from './runtime-store-contract'

export abstract class OrcaRuntimeWithRelayHostNotices extends OrcaRuntimeWithWorkspaceTabObservers {
  /** Non-throwing store read for fallback RPC paths that must degrade to null when store-less. */
  peekStore(): RuntimeStore | null {
    return this.store
  }

  /** What mobileRelay.hosts.list answers changed. */
  notifyRelayHostsChanged(): void {
    this.emitClientEvent({ type: 'relayHostsChanged' })
  }

  /** A relayed server's agent rows changed. */
  notifyRelayHostRowsChanged(hostId: `runtime:${string}`): void {
    this.emitClientEvent({ type: 'relayHostRowsChanged', hostId })
  }
}

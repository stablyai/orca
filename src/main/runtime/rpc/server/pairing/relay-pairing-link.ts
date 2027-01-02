import type { RelayRevokeOutboxItem } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { MobileRelayPairingProvider } from '../runtime-rpc-pairing-types'

/** The Orca Relay service this server pairs phones through, while the app has one running. */
export class RelayPairingLink {
  private service: MobileRelayPairingProvider | null = null
  // Why: lets an automatic mint install a provider whose launch-time construction failed.
  private installService: (() => Promise<unknown>) | null = null

  get provider(): MobileRelayPairingProvider | null {
    return this.service
  }

  get installer(): (() => Promise<unknown>) | null {
    return this.installService
  }

  setProvider(provider: MobileRelayPairingProvider | null): void {
    this.service = provider
  }

  setInstaller(install: (() => Promise<unknown>) | null): void {
    this.installService = install
  }

  demandChanged(): void {
    this.service?.onDemandStateChanged?.()
  }

  revokeQueued(item: RelayRevokeOutboxItem): void {
    this.service?.onDeviceRevokeQueued(item)
  }
}

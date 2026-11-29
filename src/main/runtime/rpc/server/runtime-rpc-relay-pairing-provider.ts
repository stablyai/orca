// The Relay pairing provider as a mint awaits it, and dev builds' test Relay invites.
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { withTestRelayInvite } from './pairing/runtime-relay-test-invite'
import type { MobileRelayPairingProvider } from './runtime-rpc-pairing-types'
import { RuntimeRpcBotShareOffers } from './runtime-rpc-bot-share-offers'

// How long an automatic mint waits for an on-demand Relay install before reporting it missing.
const RELAY_PROVIDER_INSTALL_WAIT_MS = 15_000

export class RuntimeRpcRelayPairingProvider extends RuntimeRpcBotShareOffers {
  /** The Relay provider, after an on-demand install. Bounded: the install waits for the persisted
   *  proxy, which has no time limit of its own. */
  protected async installedRelayPairingProvider(): Promise<MobileRelayPairingProvider | null> {
    if (!this.mobileRelayPairingProvider && this.mobileRelayPairingProviderInstaller) {
      await withTimeout(
        this.mobileRelayPairingProviderInstaller(),
        RELAY_PROVIDER_INSTALL_WAIT_MS,
        undefined
      )
    }
    return this.mobileRelayPairingProvider
  }

  /** Test-only, dev builds (runtime-relay-endpoint.ts): a paired-desktop offer with a Relay invite. */
  withTestRelayInvite<T extends { pairingUrl: string; deviceId: string }>(offer: T) {
    return withTestRelayInvite(offer, {
      provider: () => this.installedRelayPairingProvider(),
      bind: (deviceId, binding) => this.setRelayDeviceBinding(deviceId, binding),
      retain: (deviceId, binding) => this.queueOrRetainRelayDeviceRevoke(deviceId, binding)
    })
  }
}

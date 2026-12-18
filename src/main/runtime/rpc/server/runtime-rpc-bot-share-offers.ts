// Teammates' devices for the bots this host shares: a device's offer after its accept, and a key for a
// teammate's phone that their computer asks for.
import {
  mintBotShareOffer,
  type BotShareOfferAsk,
  type BotShareOfferDeps
} from './pairing/bot-share-offer'
import { provisionBotSharePhone } from './pairing/bot-share-phone'
import type {
  BotShareProvisionedPhone,
  BotShareProvisionPhoneParams
} from '../../../../shared/bots/bot-share-phone'
import type { BotTeamShareOffer } from '../../../../shared/bots/bot-team-share-seal'
import { installBotSharePhoneCredential } from '../../../bots/team-share/bot-share-phone-credentials'
import type { MobileRelayPairingProvider } from './runtime-rpc-pairing-types'
import { RuntimeRpcPairing } from './runtime-rpc-pairing'

export class RuntimeRpcBotShareOffers extends RuntimeRpcPairing {
  /** A teammate's device asked to reach a shared bot: see `mintBotShareOffer`. */
  async mintBotShareOffer(ask: BotShareOfferAsk): Promise<BotTeamShareOffer> {
    return await mintBotShareOffer(await this.botShareOfferDeps(), ask)
  }

  /** A teammate's computer asked for its phone's key: see `provisionBotSharePhone`. */
  async provisionBotSharePhone(
    parentDeviceId: string,
    params: BotShareProvisionPhoneParams
  ): Promise<BotShareProvisionedPhone> {
    return await provisionBotSharePhone(
      {
        ...(await this.botShareOfferDeps()),
        bots: () => this.runtime.bots.list(),
        installCredential: (phone, hash) =>
          installBotSharePhoneCredential(this.runtime.getConnectorCloud(), phone, hash),
        revokeDevices: (botId, accountId) => this.revokeBotShareDevices(botId, accountId)
      },
      parentDeviceId,
      params
    )
  }

  private async botShareOfferDeps(): Promise<BotShareOfferDeps> {
    const { signal } = this.local.listenerShutdown
    const store = this.botShareDevices
    const hostPublicKeyB64 = this.e2eeKeypair?.publicKeyB64
    let relay: MobileRelayPairingProvider | null | undefined
    const assertCurrent = () => {
      if (
        !this.isPairingSessionCurrent(signal) ||
        (relay !== undefined && relay !== this.mobileRelayPairingProvider) ||
        store !== this.botShareDevices ||
        !this.registryActive ||
        !this.local.pairingAllowed ||
        this.local.idleStopFenced ||
        this.pairingInitializationFailure
      ) {
        throw new Error('share_offer_unavailable')
      }
    }
    assertCurrent()
    relay = await this.ensureRelayPairingProvider()
    assertCurrent()
    if (!store || !relay || !hostPublicKeyB64) {
      throw new Error('share_offer_unavailable')
    }
    return {
      store,
      assertCurrent,
      relay,
      hostPublicKeyB64,
      retireBinding: (device) => this.retireBotShareBinding(device),
      bindRelay: (deviceId, binding) => this.setRelayDeviceBinding(deviceId, binding, assertCurrent)
    }
  }
}

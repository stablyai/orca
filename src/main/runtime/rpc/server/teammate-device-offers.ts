// Teammates' devices for the bots this host shares: a device's offer after its accept, and a key for a
// teammate's phone that their computer asks for.
import { mintBotShareOffer, type BotShareOfferDeps } from './pairing/bot-share-offer'
import { DeliverAgainError } from '../../../connector-cloud/connector-deliver-again'
import type { BotShareOfferMint } from '../../../bots/sharing/bot-team-share-deliveries'
import { provisionBotSharePhone, type BotSharePhoneDeps } from './pairing/bot-share-phone'
import type {
  BotShareProvisionedPhone,
  BotShareProvisionPhoneParams
} from '../../../../shared/bots/sharing/bot-share-phone'
import type { BotTeamShareOffer } from '../../../../shared/bots/sharing/bot-team-share-seal'
import { installBotSharePhoneCredential } from '../../../bots/team-share/bot-share-phone-credentials'
import type { BotShareDeviceStore } from './pairing/bot-share-device-store'
import type { PhoneAccountAccess } from '../../../phone-account-access/phone-account-access'
import type { MobileRelayPairingProvider } from './runtime-rpc-pairing-types'
import type { TeammateDevices } from './teammate-devices'

type TeammateDeviceOffersHost = Pick<BotSharePhoneDeps, 'bots'> & {
  store: () => BotShareDeviceStore | null
  relayProvider: () => MobileRelayPairingProvider | null
  hostPublicKeyB64: () => string | null
  setRelayDeviceBinding: BotShareOfferDeps['bindRelay']
  queueRelayDeviceRevoke: BotShareOfferDeps['revokeRelay']
  teammates: () => PhoneAccountAccess['teammates'] | undefined
  connectorCloud: () => Parameters<typeof installBotSharePhoneCredential>[0]
}

export class TeammateDeviceOffers {
  constructor(
    private readonly devices: Pick<TeammateDevices, 'phones' | 'revoke'>,
    private readonly host: TeammateDeviceOffersHost
  ) {}

  /** A teammate's device asked to reach a shared bot: see `mintBotShareOffer`. */
  async mint({
    signedInPhone,
    ...ask
  }: Parameters<BotShareOfferMint>[0]): Promise<BotTeamShareOffer> {
    if (!signedInPhone) {
      return await mintBotShareOffer(this.offerDeps(), ask)
    }
    const { phoneKey, phonePass } = signedInPhone
    const pass =
      (await this.host.teammates()?.check({ accountId: ask.accountId, phoneKey }, phonePass)) ??
      'failed'
    if (typeof pass === 'string') {
      throw pass === 'try_again' ? new DeliverAgainError() : new Error(pass)
    }
    this.devices.phones.extend(pass)
    const { until: _until, ...accountPhone } = pass
    return await mintBotShareOffer(this.offerDeps(), { ...ask, accountPhone })
  }

  /** A teammate's computer asked for its phone's key: see `provisionBotSharePhone`. */
  async provisionPhone(
    parentDeviceId: string,
    params: BotShareProvisionPhoneParams
  ): Promise<BotShareProvisionedPhone> {
    return await provisionBotSharePhone(
      {
        ...this.offerDeps(),
        bots: this.host.bots,
        installCredential: (phone, hash) =>
          installBotSharePhoneCredential(this.host.connectorCloud(), phone, hash),
        revokeDevices: (botId, accountId) => this.devices.revoke(botId, accountId)
      },
      parentDeviceId,
      params
    )
  }

  private offerDeps(): BotShareOfferDeps {
    const store = this.host.store()
    const relay = this.host.relayProvider()
    const hostPublicKeyB64 = this.host.hostPublicKeyB64()
    if (!store || !relay || !hostPublicKeyB64) {
      throw new Error('share_offer_unavailable')
    }
    return {
      store,
      relay,
      hostPublicKeyB64,
      bindRelay: this.host.setRelayDeviceBinding,
      revokeRelay: this.host.queueRelayDeviceRevoke
    }
  }
}

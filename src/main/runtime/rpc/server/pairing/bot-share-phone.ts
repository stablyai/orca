// A teammate's computer asks for a key for its phone: a child of its own share device row, bound to the
// same bot and account, whose share credential Orca Cloud holds before the phone hears of it.
import type { Bot } from '../../../../../shared/bot-types'
import {
  sealBotTeamShareOffer,
  type BotTeamShareOffer
} from '../../../../../shared/bots/bot-team-share-seal'
import type {
  BotShareProvisionedPhone,
  BotShareProvisionPhoneParams
} from '../../../../../shared/bots/bot-share-phone'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import type { BotSharePhoneCredential } from '../../../../bots/team-share/bot-share-phone-credentials'
import { bindBotShareDevice, inviteBotShareDevice, type BotShareOfferDeps } from './bot-share-offer'

export type BotSharePhoneDeps = BotShareOfferDeps & {
  bots: () => readonly Pick<Bot, 'id' | 'shares'>[]
  installCredential: (phone: BotSharePhoneCredential, credentialHash: string) => Promise<boolean>
  /** Ends the account's devices on the bot, as removing its share does. */
  revokeDevices: (botId: string, accountId: string) => Promise<boolean>
}

export async function provisionBotSharePhone(
  deps: BotSharePhoneDeps,
  parentDeviceId: string,
  params: BotShareProvisionPhoneParams
): Promise<BotShareProvisionedPhone> {
  // Only a teammate's own computer, while its share stands: never a phone asking for another phone.
  const parent = deps.store.lookupDeviceKey(parentDeviceId)
  if (parent.kind !== 'found' || parent.device.parentDeviceId !== undefined) {
    throw new Error('share_phone_refused')
  }
  const { botId, accountId } = parent.device
  const shareOf = () =>
    deps
      .bots()
      .find((bot) => bot.id === botId)
      ?.shares?.find((share) => share.kind === 'account' && share.accountId === accountId)
  const share = shareOf()
  if (!share) {
    throw new Error('share_phone_refused')
  }
  // Runs in the write turn: behind the computer's ID replacement, an add would orphan the phone.
  const assertParentCurrent = () => {
    deps.assertCurrent()
    if (deps.store.get(parentDeviceId) !== parent.device) {
      throw new Error('share_phone_refused')
    }
  }
  const { device, added } = await bindBotShareDevice(
    { ...deps, assertCurrent: assertParentCurrent },
    {
      botId,
      accountId,
      devicePublicKey: params.devicePublicKey,
      phone: { parentDeviceId, shareId: share.shareId }
    }
  )
  let offer: BotTeamShareOffer | undefined
  if (!added) {
    offer = await inviteBotShareDevice(deps, device)
  }
  const credential = { botId, shareId: share.shareId, deviceId: offer?.deviceId ?? device.deviceId }
  if (!(await deps.installCredential(credential, params.credentialHash))) {
    deps.assertCurrent()
    if (added) {
      await deps.store.remove(device.deviceId, () => {
        deps.assertCurrent()
        if (deps.store.get(device.deviceId) !== device) {
          throw new Error('share_offer_unavailable')
        }
      })
    }
    throw new Error('share_credential_not_installed')
  }
  deps.assertCurrent()
  offer ??= await inviteBotShareDevice(deps, device)
  // A remove that landed meanwhile found no phone row to end; end the one just made.
  if (shareOf()?.shareId !== share.shareId) {
    await deps.revokeDevices(botId, accountId)
    throw new Error('share_phone_refused')
  }
  if (deps.store.get(offer.deviceId)?.parentDeviceId !== parentDeviceId) {
    throw new Error('share_phone_refused')
  }
  return {
    deviceId: offer.deviceId,
    sealedOffer: sealBotTeamShareOffer(NODE_PAIRED_E2EE_PRIMITIVES, {
      sealKey: params.sealKey,
      offer
    })
  }
}

// A teammate's device asked to reach a shared bot: its share device row, one per device key on that bot
// and account (and, for a phone, the computer that asked for it), with a fresh Relay invite on it. An
// invite lives ten minutes, so a repeat ask after it lapsed mints another on the same row, never a
// second row.
import type { BotTeamShareOffer } from '#shared/bots/sharing/bot-team-share-seal'
import { isDevicePublicKeyB64 } from '#shared/remote-runtime/pairing/device-key-proof'
import { sameRelayAccount } from '../../../mobile-cloud-relay/authentication/relay-auth-identity'
import type { RelayDeviceBinding } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { MobileRelayPairingProvider } from '../runtime-rpc-pairing-types'
import type { AccountPhone } from './device-entry'
import type { BotShareDevice, BotShareDeviceStore, BotShareGrant } from './bot-share-device-store'

/** `devicePublicKey`: the device's Ed25519 key, which it signs in to Relay and this host with.
 *  `accountPhone`: a phone's own sign-in accepted, as its pass proves it, with no computer behind it.
 *  `acceptedShareId`: the share that was accepted.
 *  `phone`: the teammate's computer that asked for a phone's key, and the share it is under. */
type BotShareOfferAsk = BotShareGrant & {
  devicePublicKey: string
  acceptedShareId?: string
  accountPhone?: AccountPhone
  phone?: { parentDeviceId: string; shareId: string }
}

export type BotShareOfferDeps = {
  store: BotShareDeviceStore
  relay: Pick<MobileRelayPairingProvider, 'createPairingRelay'>
  hostPublicKeyB64: string
  bindRelay: (deviceId: string, binding: RelayDeviceBinding) => Promise<boolean>
  revokeRelay: (binding: RelayDeviceBinding) => void
}

export async function mintBotShareOffer(
  deps: BotShareOfferDeps,
  ask: BotShareOfferAsk
): Promise<BotTeamShareOffer> {
  const { device } = await bindBotShareDevice(deps.store, ask)
  return await inviteBotShareDevice(deps, device)
}

/** The ask's row: the one its key already has under the same bot, account and parent, else a new one. */
export async function bindBotShareDevice(
  store: BotShareDeviceStore,
  ask: BotShareOfferAsk
): Promise<{ device: BotShareDevice; added: boolean }> {
  if (!isDevicePublicKeyB64(ask.devicePublicKey)) {
    throw new Error('invalid_device_key')
  }
  return await store.findOrAdd(
    (row) => {
      if (row.devicePublicKeyB64 !== ask.devicePublicKey) {
        return false
      }
      // One key never has two kinds of rights.
      if ((row.accountPhone === undefined) !== (ask.accountPhone === undefined)) {
        throw new Error('device_key_in_use')
      }
      return (
        row.parentDeviceId === ask.phone?.parentDeviceId &&
        row.botId === ask.botId &&
        row.accountId === ask.accountId
      )
    },
    {
      botId: ask.botId,
      accountId: ask.accountId,
      scope: ask.phone || ask.accountPhone ? 'mobile' : 'runtime',
      ...(ask.accountPhone ? { accountPhone: ask.accountPhone } : {}),
      devicePublicKeyB64: ask.devicePublicKey,
      ...(ask.acceptedShareId ? { acceptedShareId: ask.acceptedShareId } : {}),
      ...ask.phone
    }
  )
}

/** A fresh Relay invite on the row, bound to it unless it already holds its resume credential. */
export async function inviteBotShareDevice(
  deps: BotShareOfferDeps,
  device: BotShareDevice
): Promise<BotTeamShareOffer> {
  const { relay, binding } = await deps.relay.createPairingRelay(device.deviceId)
  const current = deps.store.get(device.deviceId)
  if (!current) {
    // Revoked while the invite was minted: the cloud must forget that invite too.
    deps.revokeRelay(binding)
    throw new Error('share_device_revoked')
  }
  if (
    !holdsResumeCredential(current, binding) &&
    !(await deps.bindRelay(device.deviceId, binding))
  ) {
    deps.revokeRelay(binding)
    throw new Error('relay_binding_failed')
  }
  return {
    v: 1,
    botId: device.botId,
    deviceId: device.deviceId,
    hostPublicKeyB64: deps.hostPublicKeyB64,
    relay
  }
}

/** Its 30-day resume credential is installed on this Relay host: an invite's expiry would end the
 *  standing Relay demand it keeps. */
function holdsResumeCredential(device: BotShareDevice, minted: RelayDeviceBinding): boolean {
  const current = device.relayBinding
  return (
    current !== undefined &&
    current.inviteExpiresAt === undefined &&
    current.relayHostId === minted.relayHostId &&
    sameRelayAccount(current.ownerIdentityKey, minted.ownerIdentityKey)
  )
}

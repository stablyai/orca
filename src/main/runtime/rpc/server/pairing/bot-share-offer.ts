// A teammate's device asked to reach a shared bot: its share device row, one per device key on that bot
// and account (and, for a phone, the computer that asked for it), with a fresh Relay invite on it. An
// invite lives ten minutes, so a repeat ask after it lapsed mints another on the same row, never a
// second row.
import type { BotTeamShareOffer } from '../../../../../shared/bots/bot-team-share-seal'
import { isDevicePublicKeyB64 } from '../../../../../shared/remote-runtime/pairing/device-key-proof'
import type { RelayDeviceBinding } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { MobileRelayPairingProvider } from '../runtime-rpc-pairing-types'
import type { BotShareDevice, BotShareDeviceStore, BotShareGrant } from './bot-share-device-store'

/** `devicePublicKey`: the device's Ed25519 key, which it signs in to Relay and this host with.
 *  `phone`: the teammate's computer that asked for a phone's key, and the share it is under. */
export type BotShareOfferAsk = BotShareGrant & {
  devicePublicKey: string
  phone?: { parentDeviceId: string; shareId: string }
}

export type BotShareOfferDeps = {
  store: BotShareDeviceStore
  assertCurrent: () => void
  relay: Pick<MobileRelayPairingProvider, 'createPairingRelay'>
  hostPublicKeyB64: string
  bindRelay: (deviceId: string, binding: RelayDeviceBinding) => Promise<boolean>
  revokeRelay: (binding: RelayDeviceBinding) => void
}

export async function mintBotShareOffer(
  deps: BotShareOfferDeps,
  ask: BotShareOfferAsk
): Promise<BotTeamShareOffer> {
  const { device } = await bindBotShareDevice(deps, ask)
  return await inviteBotShareDevice(deps, device)
}

/** The ask's row: the one its key already has under the same bot, account and parent, else a new one. */
export async function bindBotShareDevice(
  { store, assertCurrent }: BotShareOfferDeps,
  ask: BotShareOfferAsk
): Promise<{ device: BotShareDevice; added: boolean }> {
  if (!isDevicePublicKeyB64(ask.devicePublicKey)) {
    throw new Error('invalid_device_key')
  }
  return await store.findOrAdd(
    (row) =>
      row.parentDeviceId === ask.phone?.parentDeviceId &&
      row.devicePublicKeyB64 === ask.devicePublicKey &&
      row.botId === ask.botId &&
      row.accountId === ask.accountId,
    {
      botId: ask.botId,
      accountId: ask.accountId,
      scope: ask.phone ? 'mobile' : 'runtime',
      devicePublicKeyB64: ask.devicePublicKey,
      ...ask.phone
    },
    assertCurrent
  )
}

/** A fresh Relay invite on the row, bound to it unless it already holds its resume credential. */
export async function inviteBotShareDevice(
  deps: BotShareOfferDeps,
  device: BotShareDevice
): Promise<BotTeamShareOffer> {
  deps.assertCurrent()
  const { relay, binding } = await deps.relay.createPairingRelay(device.deviceId)
  try {
    deps.assertCurrent()
    const current = deps.store.get(device.deviceId)
    if (!current) {
      throw new Error('share_device_revoked')
    }
    if (!holdsResumeCredential(current, binding)) {
      if (!(await deps.bindRelay(device.deviceId, binding))) {
        throw new Error('relay_binding_failed')
      }
      deps.assertCurrent()
    }
  } catch (error) {
    // Relay revokes every credential and invite for this device.
    if (binding.relayDeviceId === device.deviceId && deps.store.isUnclaimed(device)) {
      deps.revokeRelay(binding)
    }
    throw error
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
    current.ownerIdentityKey === minted.ownerIdentityKey
  )
}

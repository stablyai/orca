// An invite refresh keeps the key's row until its Relay host or owner changes.
import { randomUUID } from 'node:crypto'
import { sameRelayFamily } from './relay-binding-family'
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
  retireBinding: (device: BotShareDevice) => Promise<boolean>
  bindRelay: (deviceId: string, binding: RelayDeviceBinding) => Promise<boolean>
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
  if (device.retiredBinding) {
    device = await finishRetirement(deps, device)
  }
  const { relay, binding } = await mint(deps, device, device.deviceId)
  const current = deps.store.get(device.deviceId)
  if (!current) {
    throw new Error('share_device_revoked')
  }
  if (current !== device) {
    if (!current.relayBinding || !sameRelayFamily(current.relayBinding, binding)) {
      throw new Error('share_offer_unavailable')
    }
    return offer(deps, current, relay)
  }
  if (current.relayBinding && !sameRelayFamily(current.relayBinding, binding)) {
    // An invite identifies its owner only after minting. The unused invite on the old ID expires.
    const next = await mint(deps, device, randomUUID())
    if (!sameRelayFamily(binding, next.binding)) {
      throw new Error('share_offer_unavailable')
    }
    const replacement = await deps.store.replaceRelayDevice(
      device,
      next.binding,
      deps.assertCurrent
    )
    await finishRetirement(deps, replacement)
    return offer(deps, replacement, next.relay)
  }
  if (!current.relayBinding || current.relayBinding.inviteExpiresAt !== undefined) {
    if (!(await deps.bindRelay(device.deviceId, binding))) {
      throw new Error('relay_binding_failed')
    }
  }
  return offer(deps, device, relay)
}

async function mint(deps: BotShareOfferDeps, device: BotShareDevice, id: string) {
  deps.assertCurrent()
  if (deps.store.get(device.deviceId) !== device) {
    throw new Error('share_offer_unavailable')
  }
  const minted = await deps.relay.createPairingRelay(id)
  deps.assertCurrent()
  if (minted.binding.relayDeviceId !== id) {
    throw new Error('relay_binding_failed')
  }
  return minted
}

async function finishRetirement(deps: BotShareOfferDeps, device: BotShareDevice) {
  deps.assertCurrent()
  if (deps.store.get(device.deviceId) !== device || !(await deps.retireBinding(device))) {
    throw new Error('share_offer_unavailable')
  }
  await deps.store.clearRetiredBinding(device, deps.assertCurrent)
  deps.assertCurrent()
  const current = deps.store.get(device.deviceId)
  if (!current) {
    throw new Error('share_device_revoked')
  }
  return current
}

function offer(
  deps: BotShareOfferDeps,
  device: BotShareDevice,
  relay: BotTeamShareOffer['relay']
): BotTeamShareOffer {
  deps.assertCurrent()
  if (!deps.store.get(device.deviceId)) {
    throw new Error('share_device_revoked')
  }
  return {
    v: 1,
    botId: device.botId,
    deviceId: device.deviceId,
    hostPublicKeyB64: deps.hostPublicKeyB64,
    relay
  }
}

// A shared bot's deliveries on its host: an invite that signed in as an Orca account, and a
// teammate's device asking to reach the bot. Each is done only once handled, so the share's next
// delivery waits for it.
import {
  botAccountShare,
  withBotShareAnswer,
  withBotShareResolved,
  withBotSharesReached,
  type BotShareAnswer
} from '#shared/bots/sharing/bot-team-shares'
import { isTeamShareId } from '#shared/bots/sharing/bot-share-role'
import type { ConnectorDelivery } from '#shared/connectors/connector-cloud-contract'
import type { Bot } from '#shared/bot-types'
import * as z from 'zod'
import {
  shareOfferPath,
  type ConnectorShareOfferRequest
} from '#shared/connectors/connector-share-contract'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import {
  sealBotTeamShareOffer,
  type BotTeamShareOffer
} from '#shared/bots/sharing/bot-team-share-seal'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '#shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import type { BotHostUpdates } from '#shared/rpc-contract/bots-params'
import { botSharedWithAccount } from '../team-share/bot-share-access'
import type { BotShareRoles } from '../team-share/bot-share-roles'

type ShareResolved = Extract<ConnectorDelivery, { kind: 'share_resolved' }>
type SharedBotsEditor = {
  list: () => readonly Pick<Bot, 'id' | 'shares'>[]
  // BotController.update: the edit reads the bot as saved, inside its write queue.
  update: (
    botId: string,
    edit: (saved: Pick<Bot, 'shares'>) => Pick<BotHostUpdates, 'shares'>
  ) => Promise<unknown>
}
type ShareAccept = Extract<ConnectorDelivery, { kind: 'share_accept' }>

/** Rewrites the invite as the account; false once it was removed or is another email's. */
export async function resolveBotShareInvite(
  bots: SharedBotsEditor & { shareRoles: Pick<BotShareRoles, 'teamOf'> },
  delivery: ShareResolved,
  endDevices: BotShareAcceptDeps['revokeDevices']
): Promise<boolean> {
  const bot = bots.list().find((entry) => entry.id === delivery.botId)
  const shares = bot?.shares ?? []
  const next = bot ? withBotShareResolved(shares, delivery, bots.shareRoles.teamOf(bot.id)) : null
  if (!bot || next === null) {
    return false
  }
  if (next === shares) {
    return true
  }
  let resolved = false
  let endsTeamShare = false
  // Applied again to the list as saved, so a removal that landed meanwhile wins.
  await bots.update(bot.id, (saved) => {
    const latest = withBotShareResolved(
      saved.shares ?? [],
      delivery,
      bots.shareRoles.teamOf(bot.id)
    )
    resolved = latest !== null
    endsTeamShare =
      latest !== null &&
      (saved.shares ?? []).some(
        ({ shareId }) => isTeamShareId(shareId) && !latest.some((kept) => kept.shareId === shareId)
      )
    return latest && latest !== saved.shares ? { shares: [...latest] } : {}
  })
  // Their devices are the ended share's and sign in no more: this closes what is still open.
  if (endsTeamShare && !(await endDevices(bot.id, delivery.accountId).catch(() => false))) {
    console.warn('[bots] a teammate’s devices are not all disconnected yet', { botId: bot.id })
  }
  return resolved
}

/**
 * Binds a teammate's device to a share and mints what it connects with. One row per
 * `(devicePublicKey, botId, accountId)`, so one device key can reach several shared agents: a
 * repeat accept for the same three (its relay invite expired before the teammate's Orca used it)
 * reuses that row and mints a fresh invite, never a second row. Each call returns a new offer.
 */
export type BotShareOfferMint = (input: {
  botId: string
  accountId: string
  devicePublicKey: string
  acceptedShareId: string
  /** From a phone's own sign-in: its pass, which must be for this account and key. */
  signedInPhone?: { phonePass: string | undefined; phoneKey: string }
}) => Promise<BotTeamShareOffer>

/** Marks the teammate's answer on the owner's list (the Share dialog shows it); false once the share
 *  isn't theirs. A decline notifies no one. */
export async function answerBotShare(
  bots: SharedBotsEditor,
  answer: BotShareAnswer & { botId: string },
  at: number
): Promise<boolean> {
  if (
    !botAccountShare(
      bots.list().find((bot) => bot.id === answer.botId)?.shares,
      answer.shareId,
      answer.accountId
    )
  ) {
    return false
  }
  await bots.update(answer.botId, (saved) => {
    const next = withBotShareAnswer(saved.shares ?? [], answer, at)
    return next !== saved.shares ? { shares: [...next] } : {}
  })
  return true
}

/** Marks accepted every share whose teammate already reaches the bot: accepted before the list kept
 *  answers. `reached` is each bot's accounts with a share device. */
export async function markReachedBotShares(
  bots: SharedBotsEditor,
  reached: ReadonlyMap<string, ReadonlySet<string>>,
  at: number
): Promise<void> {
  for (const bot of bots.list()) {
    const accounts = reached.get(bot.id)
    const shares = bot.shares ?? []
    if (accounts && withBotSharesReached(shares, accounts, at) !== shares) {
      await bots.update(bot.id, (saved) => {
        const next = withBotSharesReached(saved.shares ?? [], accounts, at)
        return next !== saved.shares ? { shares: [...next] } : {}
      })
    }
  }
}

export type BotShareAcceptDeps = {
  bots: { list: () => readonly Pick<Bot, 'id' | 'shares'>[] }
  /** A share through the team may give nothing now: the team is paused, or they left it. */
  accessOf: BotShareRoles['accessOf']
  mintOffer: BotShareOfferMint
  /** Ends the account's devices on the bot, as removing its share does. */
  revokeDevices: (botId: string, accountId: string) => Promise<boolean>
  /** Marks the share accepted on the owner's list once its offer is out. */
  markAccepted?: (answer: BotShareAnswer & { botId: string }) => Promise<unknown>
  /** putBotShareOffer, as the signed-in account. */
  putOffer: (
    botId: string,
    shareId: string,
    request: ConnectorShareOfferRequest
  ) => Promise<{ ok: true } | { ok: false; error: string }>
}

/** PUTs the sealed offer for the teammate's next shares read. */
export async function putBotShareOffer(
  cloud: Pick<ConnectorCloud, 'call'> | null,
  botId: string,
  shareId: string,
  request: ConnectorShareOfferRequest
): Promise<{ ok: true } | { ok: false; error: string }> {
  const sent = cloud
    ? await cloud.call(shareOfferPath(botId, shareId), request, z.undefined(), { method: 'PUT' })
    : null
  return sent?.ok ? { ok: true } : { ok: false, error: sent?.error ?? 'offer_not_sent' }
}

/** Answers the accept with an offer sealed to the device; false once the share isn't that account's,
 *  or gives them nothing now. */
export async function acceptBotShare(
  deps: BotShareAcceptDeps,
  delivery: ShareAccept
): Promise<boolean> {
  const currentShare = () => {
    const access = deps.accessOf(delivery)
    return access === 'full' || access === 'member'
      ? botAccountShare(
          deps.bots.list().find((entry) => entry.id === delivery.botId)?.shares,
          delivery.shareId,
          delivery.accountId
        )
      : null
  }
  const share = currentShare()
  if (!share) {
    return false
  }
  const offer = await deps.mintOffer({
    botId: delivery.botId,
    accountId: share.accountId,
    devicePublicKey: delivery.devicePublicKey,
    acceptedShareId: share.shareId,
    ...(delivery.phone
      ? { signedInPhone: { phonePass: delivery.phonePass, phoneKey: delivery.sealKey } }
      : {})
  })
  // A remove that landed during the mint found no row to end; end the one just minted.
  if (!currentShare()) {
    if (!botSharedWithAccount(deps.bots.list(), delivery)) {
      await deps.revokeDevices(delivery.botId, delivery.accountId)
    }
    return false
  }
  const request: ConnectorShareOfferRequest = {
    v: 1,
    devicePublicKey: delivery.devicePublicKey,
    sealedOffer: sealBotTeamShareOffer(NODE_PAIRED_E2EE_PRIMITIVES, {
      sealKey: delivery.sealKey,
      offer
    })
  }
  const sent = await deps.putOffer(delivery.botId, delivery.shareId, request)
  if (!sent.ok) {
    // Refused with why: the teammate's Orca asks again, with the same key.
    throw new Error(sent.error)
  }
  await deps.markAccepted?.({ ...delivery, answer: 'accepted' })
  return true
}

// A shared bot's deliveries on its host: an invite that signed in as an Orca account, and a
// teammate's device asking to reach the bot. Each is done only once handled, so the share's next
// delivery waits for it.
import {
  botAccountShare,
  withBotShareAnswer,
  withBotSharesReached,
  type BotShareAnswer
} from '#shared/bots/sharing/bot-team-shares'
import {
  botInvitedShares,
  botShareListOf,
  botViewOnlyFor,
  withBotShareListEdited,
  withBotShareListResolved,
  type BotShareListsEdit
} from '#shared/bots/sharing/bot-view-only-shares'
import type { ConnectorDelivery } from '#shared/connectors/connector-cloud-contract'
import type { Bot } from '#shared/bot-types'
import * as z from 'zod'
import { shareOfferPath, type ConnectorShareOfferRequest } from '#shared/connector-share-contract'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import {
  sealBotTeamShareOffer,
  type BotTeamShareOffer
} from '#shared/bots/sharing/bot-team-share-seal'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '#shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import type { BotHostUpdates } from '#shared/rpc-contract/bots-params'
import { botSharedWithAccount } from '../team-share/bot-share-access'

type ShareResolved = Extract<ConnectorDelivery, { kind: 'share_resolved' }>
type ShareListBot = Pick<Bot, 'id' | 'shares' | 'viewOnlyShares'>
type SharedBotsEditor = {
  list: () => readonly ShareListBot[]
  // BotController.update: the edit reads the bot as saved, inside its write queue.
  update: (
    botId: string,
    edit: (saved: Omit<ShareListBot, 'id'>) => Pick<BotHostUpdates, 'shares' | 'viewOnlyShares'>
  ) => Promise<unknown>
}
type ShareAccept = Extract<ConnectorDelivery, { kind: 'share_accept' }>

/** Rewrites the invite as the account; false once it was removed or is another email's. */
export async function resolveBotShareInvite(
  bots: SharedBotsEditor,
  delivery: ShareResolved
): Promise<boolean> {
  const bot = bots.list().find((entry) => entry.id === delivery.botId)
  const next = bot ? withBotShareListResolved(bot, delivery) : null
  if (!bot || next === null) {
    return false
  }
  if (!next.shares && !next.viewOnlyShares) {
    return true
  }
  let resolved = false
  // Applied again to the list as saved, so a removal that landed meanwhile wins.
  await bots.update(bot.id, (saved) => {
    const latest = withBotShareListResolved(saved, delivery)
    resolved = latest !== null
    return latest ?? {}
  })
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
  const bot = bots.list().find((entry) => entry.id === answer.botId)
  if (!bot || !botAccountShare(botInvitedShares(bot), answer.shareId, answer.accountId)) {
    return false
  }
  await bots.update(answer.botId, (saved) =>
    withBotShareListEdited(saved, answer.shareId, (shares) =>
      withBotShareAnswer(shares, answer, at)
    )
  )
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
    const marked = (saved: Omit<ShareListBot, 'id'>): BotShareListsEdit => {
      const { shares = [], viewOnlyShares = [] } = saved
      const next = accounts ? withBotSharesReached(shares, accounts, at) : shares
      const viewing = accounts ? withBotSharesReached(viewOnlyShares, accounts, at) : viewOnlyShares
      return {
        ...(next !== shares ? { shares: [...next] } : {}),
        ...(viewing !== viewOnlyShares ? { viewOnlyShares: [...viewing] } : {})
      }
    }
    const { shares, viewOnlyShares } = marked(bot)
    if (shares || viewOnlyShares) {
      await bots.update(bot.id, marked)
    }
  }
}

export type BotShareAcceptDeps = {
  bots: { list: () => readonly ShareListBot[] }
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

/** Answers the accept with an offer sealed to the device; false once the share isn't that account's, or
 *  when a phone signs in to a view-only one: those open on a computer alone. */
export async function acceptBotShare(
  deps: BotShareAcceptDeps,
  delivery: ShareAccept
): Promise<boolean> {
  const currentBot = () => deps.bots.list().find((entry) => entry.id === delivery.botId)
  const currentShare = () => {
    const bot = currentBot()
    return bot && !(delivery.phone && botShareListOf(bot, delivery.shareId) === 'viewOnlyShares')
      ? botAccountShare(botInvitedShares(bot), delivery.shareId, delivery.accountId)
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
    ...(delivery.phone
      ? { signedInPhone: { phonePass: delivery.phonePass, phoneKey: delivery.sealKey } }
      : {})
  })
  // A remove that landed during the mint found no row to end; end the one just minted.
  if (!currentShare()) {
    // Shared again meanwhile, under a new id: what they have now stays.
    if (
      !botSharedWithAccount(deps.bots.list(), delivery) &&
      !botViewOnlyFor(currentBot(), delivery.accountId)
    ) {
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

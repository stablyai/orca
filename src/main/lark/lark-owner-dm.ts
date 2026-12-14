// A post the bot starts in its paired owner's Feishu/Lark DM: an automation's result, or `orca feishu
// post`. The destination is the credential's trusted owner (the owner's open_id, or the p2p chat that
// owner was paired in); a chat bound to a conversation must still pass #67936's owner-DM gate.
import { createHash } from 'node:crypto'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { botLarkApps, type Bot } from '../../shared/bot-types'
import { chooseLarkProactiveApp } from '../../shared/lark/lark-proactive-app'
import type { LarkAppCredential } from './lark-credential-store'
import { LarkRestClient, isLarkChatGoneError } from './lark-rest-client'
import type {
  LarkOwnerDmPostResult,
  LarkOwnerDmPostRefusal
} from '../../shared/connector-bot-lark-contract'
import { deliverLarkAnswer } from './lark-bridge-delivery'
import { larkOwnerDmLink } from './lark-mirror'
import { larkConversationExternalId } from './lark-message-text'

export type LarkOwnerDmDeps = {
  seam: () => ExternalConversationSeam | null
  /** The credential's trusted owner open_id; null while the app has no paired owner. */
  getOwnerOpenId: (appId: string) => string | null
  /** The p2p chat the owner was paired in, learned only where ownership was established. */
  getOwnerChatId: (appId: string) => string | null
}

export type LarkOwnerDmRefusal = 'not_paired' | 'not_owner' | 'not_owner_dm'

export type LarkOwnerDmPlan =
  | { ok: true; ownerOpenId: string; chatId?: string }
  | { ok: false; refusal: LarkOwnerDmRefusal }

/** Where a proactive post goes, proven now: the current credential owner and no one else. A stored
 *  chat id that a conversation is bound to must still be the owner's DM by the gate; while unbound
 *  (first contact), it was written only at pairing or by a send to the owner's open_id, so it is
 *  trusted — but with no seam installed the gate cannot look at it at all, so it is refused. */
export function planLarkOwnerDm(
  deps: LarkOwnerDmDeps,
  appId: string,
  requestedOpenId?: string
): LarkOwnerDmPlan {
  const ownerOpenId = deps.getOwnerOpenId(appId)
  if (!ownerOpenId) {
    return { ok: false, refusal: 'not_paired' }
  }
  if (requestedOpenId && requestedOpenId !== ownerOpenId) {
    return { ok: false, refusal: 'not_owner' }
  }
  const chatId = deps.getOwnerChatId(appId) ?? undefined
  if (chatId) {
    const seam = deps.seam()
    if (!seam) {
      return { ok: false, refusal: 'not_owner_dm' }
    }
    const externalId = larkConversationExternalId(appId, chatId)
    const bound = seam.linkedChat({ source: 'lark', externalId })
    // A bound chat that no longer passes the owner gate (a member's DM displaced it) is refused.
    if (bound && !larkOwnerDmLink(deps, appId, externalId)) {
      return { ok: false, refusal: 'not_owner_dm' }
    }
  }
  return { ok: true, ownerOpenId, ...(chatId ? { chatId } : {}) }
}

/** Whether a re-save keeps the owner's chat: only the same owner gets the chat learned for them. */
export function keptOwnerChatId(input: {
  requested?: string
  sameInstallation: boolean
  previousOwnerOpenId?: string
  ownerOpenId?: string
  existing?: LarkAppCredential | null
}): string | undefined {
  if (input.requested) {
    return input.requested
  }
  return input.sameInstallation &&
    input.ownerOpenId &&
    input.previousOwnerOpenId === input.ownerOpenId
    ? input.existing?.ownerChatId
    : undefined
}

/** Lark's uuid caps at 50 characters; 32 hex keeps a run's post stable across a retry or restart. */
export function larkOwnerPostUuid(scope: string): string {
  const digest = createHash('sha256').update(scope).digest('hex').slice(0, 32)
  return `lark-post-${digest}`
}

/** Posts a card to the owner's DM: by its chat id when known, else by the owner's open_id (the same
 *  p2p chat, which Lark opens). Returns the chat id when this post is what revealed it. */
export async function deliverLarkOwnerDm(
  client: LarkRestClient,
  input: {
    appId: string
    botName: string
    ownerOpenId: string
    chatId?: string
    markdown: string
    uuid?: string
  }
): Promise<{ chatId?: string }> {
  const result = await deliverLarkAnswer(
    client,
    {
      appId: input.appId,
      botName: input.botName,
      chatId: input.chatId ?? '',
      isGroup: false,
      ...(input.chatId ? {} : { ownerOpenId: input.ownerOpenId })
    },
    input.markdown,
    input.botName,
    { replyInThreadDisabled: new Set(), ...(input.uuid ? { uuid: input.uuid } : {}) }
  )
  return result.chatId ? { chatId: result.chatId } : {}
}

/** What a host must lend a proactive post: its bots and credentials, its live client, and its seam. */
export type LarkOwnerPostHost = {
  isEnabled: () => boolean
  readonly deps: {
    getBots: () => readonly Bot[]
    seam: () => ExternalConversationSeam | null
  }
  credentialStore: { getApp: (appId: string) => Promise<LarkAppCredential | null> }
  getRestClient: (appId: string) => LarkRestClient | null
  domainOverride?: string
  updateAppMetadata: (
    appId: string,
    patch: Pick<LarkAppCredential, 'ownerChatId'>,
    expected: (existing: LarkAppCredential) => boolean
  ) => Promise<unknown>
}

export type LarkOwnerPostInput = {
  botId: string
  text: string
  appId?: string
  to?: string
  uuid?: string
}

/** Posts to the bot's paired owner's DM, proven now; nothing goes to a member's DM or a group.
 *  `to` only names the destination (only the owner is accepted), and `appId` picks the app when the
 *  bot has more than one. */
export async function postToBotOwner(
  host: LarkOwnerPostHost,
  input: LarkOwnerPostInput
): Promise<LarkOwnerDmPostResult> {
  const refuse = (
    refusal: LarkOwnerDmPostRefusal,
    extra: { appIds?: string[]; staleAppId?: string; error?: string } = {}
  ): LarkOwnerDmPostResult => {
    console.warn('[lark-bridge] owner DM post refused', {
      botId: input.botId,
      appId: input.appId,
      refusal
    })
    return { ok: false, refusal, ...extra }
  }
  if (!host.isEnabled()) {
    return refuse('connector_off')
  }
  const text = input.text.trim()
  if (!text) {
    return refuse('empty_text')
  }
  const bot = host.deps.getBots().find((entry) => entry.id === input.botId)
  if (!bot) {
    return refuse('bot_not_found')
  }
  const appIds = botLarkApps(bot).map((app) => app.appId)
  const chosen = chooseLarkProactiveApp(bot, input.appId)
  if (!chosen.ok) {
    return refuse(chosen.refusal, {
      ...(chosen.appIds ? { appIds: chosen.appIds } : {}),
      ...(chosen.staleAppId ? { staleAppId: chosen.staleAppId } : {})
    })
  }
  const { appId } = chosen
  const credential = await host.credentialStore.getApp(appId)
  if (!credential) {
    // A preferred app whose credentials are gone must say so rather than fall back to another app.
    return chosen.via === 'preferred'
      ? refuse('preferred_app_unavailable', { appIds, staleAppId: appId })
      : refuse('app_not_found', { appIds })
  }
  const named = input.to?.trim().replace(/^@/, '').toLowerCase()
  const owner = credential.ownerOpenId?.toLowerCase()
  const ownerName = credential.ownerName?.toLowerCase()
  if (named && named !== 'owner' && named !== owner && named !== ownerName) {
    return refuse('not_owner')
  }
  const plan = planLarkOwnerDm(
    {
      seam: host.deps.seam,
      getOwnerOpenId: (id) => (id === appId ? (credential.ownerOpenId ?? null) : null),
      getOwnerChatId: (id) => (id === appId ? (credential.ownerChatId ?? null) : null)
    },
    appId
  )
  if (!plan.ok) {
    return refuse(plan.refusal)
  }
  const client =
    host.getRestClient(appId) ??
    new LarkRestClient({
      appId,
      appSecret: credential.appSecret,
      region: credential.region,
      ...(host.domainOverride ? { baseUrl: host.domainOverride } : {})
    })
  try {
    const installationId = credential.installationId
    // Same app installation and same owner as the read above: the clear and the write-back below each
    // run only for the credential they were decided on.
    const sameCredential = (existing: LarkAppCredential): boolean =>
      existing.installationId === installationId && existing.ownerOpenId === plan.ownerOpenId
    let chatId = plan.chatId
    let ownerOpenId = plan.ownerOpenId
    const deliver = (to?: string) =>
      deliverLarkOwnerDm(client, {
        appId,
        botName: bot.name,
        ownerOpenId,
        ...(to ? { chatId: to } : {}),
        markdown: text,
        ...(input.uuid ? { uuid: input.uuid } : {})
      })
    let sent: { chatId?: string }
    try {
      sent = await deliver(chatId)
    } catch (error) {
      if (!chatId || !isLarkChatGoneError(error)) {
        throw error
      }
      // Forget the chat only if it is still this installation's and this owner's, and only when the
      // clear was written: a re-pair or a re-save in between means this send is no longer ours.
      const cleared = await host
        .updateAppMetadata(
          appId,
          { ownerChatId: undefined },
          (existing) => sameCredential(existing) && existing.ownerChatId === chatId
        )
        .catch(() => null)
      if (!cleared) {
        throw error
      }
      // Re-read what was just cleared: a new owner, installation or chat learned meanwhile must stop
      // this retry rather than send the previous owner's message on the strength of the first read.
      const fresh = await host.credentialStore.getApp(appId).catch(() => null)
      if (
        !fresh ||
        fresh.installationId !== installationId ||
        fresh.ownerOpenId !== plan.ownerOpenId ||
        fresh.ownerChatId !== undefined
      ) {
        throw error
      }
      // Lark no longer accepts the stored chat (dissolved, bot removed, tenant change): retry once by
      // the owner's open_id — still owner-only — which re-learns the chat below.
      console.warn('[lark-bridge] owner DM chat is gone; retrying by open_id', { appId, chatId })
      ownerOpenId = fresh.ownerOpenId
      chatId = undefined
      sent = await deliver()
    }
    // Only a send that reached the owner reveals the p2p chat; it is kept for that same owner.
    if (!chatId && sent.chatId) {
      await host
        .updateAppMetadata(
          appId,
          { ownerChatId: sent.chatId },
          (existing) =>
            existing.installationId === installationId &&
            existing.ownerOpenId === ownerOpenId &&
            existing.ownerChatId === undefined
        )
        .catch(() => null)
    }
    return { ok: true, appId, ...(sent.chatId ? { chatId: sent.chatId } : {}) }
  } catch (error) {
    return refuse('send_failed', {
      error: error instanceof Error ? error.message : 'send_failed'
    })
  }
}

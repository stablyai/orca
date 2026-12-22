// Local actor display-name resolution (no extra Lark scopes) and owner-pairing completion.
import { larkMembersOf, type Bot } from '../../shared/bot-types'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { PlaceNameCache } from '../external-conversations/external-conversation-place'
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkOwnerPairedMetadata } from './lark-host-service-types'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'

export function larkLocalBotNames(
  apps: ReadonlyMap<string, LarkAppCredential>,
  bots: () => readonly Bot[]
): (appId: string) => string | undefined {
  return (appId) => {
    const app = apps.get(appId)
    return app && (bots().find((bot) => bot.id === app.botId)?.name ?? app.botName)
  }
}

/** How Who can ask names someone on this app: a person, or another bot. */
export function larkMemberName(
  bot: Pick<Bot, 'members'> | undefined,
  appId: string,
  openId: string
): string | undefined {
  const name = larkMembersOf(bot?.members ?? [], appId).find(
    (m) => m.kind !== 'group' && m.id === openId
  )?.name
  return name && name !== openId ? name : undefined
}

/** Finds a person's display name from local metadata/member/seen data; null if unknown (never a raw open_id). */
export function findLarkPersonName(
  appId: string,
  openId: string,
  ctx: {
    app: LarkAppCredential | undefined
    bots: readonly Bot[]
    stateStore: LarkStateStore
  }
): string | null {
  const { app, bots, stateStore } = ctx
  if (app?.ownerOpenId === openId && app.ownerName && app.ownerName !== openId) {
    return app.ownerName
  }
  const bot = app ? bots.find((b) => b.id === app.botId) : undefined
  const memberName = larkMemberName(bot, appId, openId)
  if (memberName) {
    return memberName
  }
  const seen = stateStore.listSeenPeople(appId).find((p) => p.openId === openId)
  if (seen?.name && seen.name !== openId) {
    return seen.name
  }
  return null
}

/** Resolves a display name from local metadata/chat-member data only; never returns a raw open_id. */
export function resolveLarkActorName(
  appId: string,
  openId: string,
  ctx: {
    app: LarkAppCredential | undefined
    bots: readonly Bot[]
    stateStore: LarkStateStore
  }
): string {
  return (
    findLarkPersonName(appId, openId, ctx) ??
    (ctx.app?.ownerOpenId === openId ? 'the owner' : 'a member')
  )
}

/** Resolves Feishu/Lark conversation place names (groups via shared TTL cache, DMs from local metadata). */
export function createLarkPlaceNamer(
  appsCache: ReadonlyMap<string, LarkAppCredential>,
  clients: ReadonlyMap<string, Pick<LarkRestClient, 'getChat'>>,
  stateStore: LarkStateStore,
  deps: { getBots: () => readonly Bot[]; now?: () => number }
) {
  const cache = new PlaceNameCache()
  return {
    resolve: (
      externalId: string,
      place: ConnectorAsker['place'],
      senderOpenId?: string
    ): Promise<string | null> => {
      const appId = parseLarkConversationExternalId(externalId)?.appId
      if (!appId) {
        return Promise.resolve(null)
      }
      if (place.kind === 'direct_message') {
        return Promise.resolve(
          senderOpenId
            ? findLarkPersonName(appId, senderOpenId, {
                app: appsCache.get(appId),
                bots: deps.getBots(),
                stateStore
              })
            : null
        )
      }
      return cache.resolve(
        `${appId}:${place.id}`,
        () => {
          const client = clients.get(appId)
          if (!client) {
            return null
          }
          return client.getChat(place.id).then((chat) => {
            const name = chat?.name.trim()
            return name && name !== place.id ? name : null
          })
        },
        deps.now?.()
      )
    },
    clearApp: (appId: string): void => cache.clearPrefix(`${appId}:`),
    clear: (): void => cache.clear()
  }
}

export async function completeLarkOwnerPairing(
  host: {
    getRestClient: (appId: string) => LarkRestClient | null
    updateAppMetadata: (
      appId: string,
      patch: Partial<Omit<LarkAppCredential, 'appId' | 'appSecret' | 'installationId'>>,
      expected?: (existing: LarkAppCredential) => boolean
    ) => Promise<LarkAppCredential | null>
  },
  app: LarkAppCredential,
  ownerOpenId: string,
  chatId: string,
  onOwnerPaired?: (
    botId: string,
    appId: string,
    ownerOpenId: string,
    metadata?: LarkOwnerPairedMetadata
  ) => Promise<void>
): Promise<void> {
  const probe = await host
    .getRestClient(app.appId)
    ?.probeAccess()
    .catch(() => null)
  const updated = await host.updateAppMetadata(
    app.appId,
    {
      ownerOpenId,
      ...(probe && probe.status !== 'auth_error'
        ? {
            groupMsgStatus: probe.groupMsgStatus,
            ...(probe.appEnabled !== undefined ? { appEnabled: probe.appEnabled } : {}),
            ...(probe.canSendReplies !== undefined ? { canSendReplies: probe.canSendReplies } : {}),
            ...(probe.botOpenId ? { botOpenId: probe.botOpenId } : {}),
            ...(probe.botName ? { botName: probe.botName } : {})
          }
        : {})
    },
    (existing) =>
      existing.installationId === app.installationId &&
      existing.botId === app.botId &&
      existing.appSecret === app.appSecret &&
      existing.region === app.region &&
      !existing.ownerOpenId
  )
  // App was disconnected, replaced, or already paired while probing: skip confirmation and agent update.
  if (!updated) {
    return
  }
  const botName = probe?.botName ?? app.botName
  await onOwnerPaired?.(app.botId, app.appId, ownerOpenId, botName ? { botName } : undefined)
  await host
    .getRestClient(app.appId)
    ?.sendMessage({
      receiveIdType: 'chat_id',
      receiveId: chatId,
      msgType: 'text',
      content: JSON.stringify({ text: 'Owner linked. You can message me here anytime.' })
    })
    .catch(() => undefined)
}

// Local actor display-name resolution (no extra Lark scopes) and owner-pairing completion.
import { botMemberSource, type Bot } from '../../shared/bot-types'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkAppRuntimeState, LarkOwnerPairedMetadata } from './lark-host-service-types'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'
import type { LarkWsManager } from './lark-ws-manager'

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
  const member = bot?.members.find(
    (m) => botMemberSource(m) === 'lark' && m.workspaceId === appId && m.id === openId
  )
  if (member?.name && member.name !== openId) {
    return member.name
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

const LARK_CHAT_NAME_TTL_MS = 10 * 60_000
const LARK_CHAT_NAME_CACHE_MAX = 500

/** Caches group chat names from the Lark REST client with in-flight deduplication; errors are not cached. */
export class LarkChatNameCache {
  private readonly entries = new Map<string, { name: string; at: number }>()
  private readonly inFlight = new Map<string, Promise<string | null>>()

  resolve(
    appId: string,
    chatId: string,
    getClient: () => Pick<LarkRestClient, 'getChat'> | null,
    now = Date.now()
  ): Promise<string | null> {
    const key = `${appId}:${chatId}`
    const cached = this.entries.get(key)
    if (cached && now - cached.at < LARK_CHAT_NAME_TTL_MS) {
      return Promise.resolve(cached.name)
    }
    const existing = this.inFlight.get(key)
    if (existing) {
      return existing
    }
    const client = getClient()
    if (!client) {
      return Promise.resolve(null)
    }
    const pending = client
      .getChat(chatId)
      .then((chat) => {
        const name = chat?.name.trim()
        if (!name || name === chatId) {
          return null
        }
        this.entries.delete(key)
        this.entries.set(key, { name, at: now })
        while (this.entries.size > LARK_CHAT_NAME_CACHE_MAX) {
          const oldest = this.entries.keys().next().value
          if (oldest === undefined) {
            break
          }
          this.entries.delete(oldest)
        }
        return name
      })
      .catch(() => null)
      .finally(() => {
        if (this.inFlight.get(key) === pending) {
          this.inFlight.delete(key)
        }
      })
    this.inFlight.set(key, pending)
    return pending
  }

  clearApp(appId: string): void {
    const prefix = `${appId}:`
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key)
      }
    }
    for (const key of this.inFlight.keys()) {
      if (key.startsWith(prefix)) {
        this.inFlight.delete(key)
      }
    }
  }

  clear(): void {
    this.entries.clear()
    this.inFlight.clear()
  }
}

/** Resolves a Feishu/Lark conversation's place name (group via cached REST, DM via local metadata). */
export function resolveLarkPlaceName(
  externalId: string,
  place: ConnectorAsker['place'],
  senderOpenId: string | undefined,
  ctx: {
    appsCache: ReadonlyMap<string, LarkAppCredential>
    clients: ReadonlyMap<string, Pick<LarkRestClient, 'getChat'>>
    getBots: () => readonly Bot[]
    stateStore: LarkStateStore
    chatNames: LarkChatNameCache
    now?: () => number
  }
): Promise<string | null> {
  const appId = parseLarkConversationExternalId(externalId)?.appId
  if (!appId) {
    return Promise.resolve(null)
  }
  if (place.kind === 'direct_message') {
    return Promise.resolve(
      senderOpenId
        ? findLarkPersonName(appId, senderOpenId, {
            app: ctx.appsCache.get(appId),
            bots: ctx.getBots(),
            stateStore: ctx.stateStore
          })
        : null
    )
  }
  return ctx.chatNames.resolve(appId, place.id, () => ctx.clients.get(appId) ?? null, ctx.now?.())
}

export function buildLarkAppRuntimeStates(
  stored: readonly LarkAppCredential[],
  ctx: {
    stateStore: LarkStateStore
    wsManager: LarkWsManager
    clients: ReadonlyMap<string, LarkRestClient>
    router: LarkRouter
  }
): LarkAppRuntimeState[] {
  return stored.map(({ appSecret: _s, updatedAt: _u, installationId: _i, ...meta }) => {
    const last = ctx.stateStore.getLastInboundMessageAt(meta.appId)
    const wsState = ctx.wsManager.getConnectionState(meta.appId)
    const wsFailureReason =
      wsState === 'failed' ? ctx.wsManager.getFailureReason(meta.appId) : undefined
    return {
      ...meta,
      wsState,
      ...(wsFailureReason ? { wsFailureReason } : {}),
      wsHistory: ctx.wsManager.getConnectionHistory(meta.appId),
      apiErrors: ctx.clients.get(meta.appId)?.lastErrors() ?? [],
      ...(!meta.ownerOpenId ? { pairingCode: ctx.router.ensurePairingCode(meta.appId) } : {}),
      ...(last !== undefined ? { lastInboundMessageAt: last } : {})
    }
  })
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

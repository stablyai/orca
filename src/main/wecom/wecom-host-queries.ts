import type { Bot } from '#shared/bot-types'
import type { OwnerPlaceTarget } from '../local-connectors/admission'
import {
  parseWeComConversationExternalId,
  wecomConversationExternalId,
  wecomPlaceRef,
  wecomReplyAccount
} from '#shared/connectors/wecom-addressing'
import type { WeComBotCredential, WeComCredentialStore } from './wecom-credential-store'
import type { WeComStateStore } from './wecom-state-store'
import type { WeComTransport } from './wecom-transport'
import { chunkWeComMarkdown, wecomSendDelay } from './wecom-text'
import { WeComApiError } from './wecom-transport'

type ManagedQueryEntry = {
  lastInboundMessageAt?: number
  connectionState: string
  lastError?: string
  transport: { state: WeComTransport['state'] }
}

export type WeComQueriesContext = {
  credentialsCache: Map<string, WeComBotCredential>
  managed: Map<string, ManagedQueryEntry>
  stateStore: WeComStateStore
  credentialStore: WeComCredentialStore
  findOrcaBot(botId: string | undefined): Bot | undefined
  getCredential(botWid: string): Promise<WeComBotCredential | null>
  getTransport(botWid: string): WeComTransport | null
}

export async function findWeComPeople(
  ctx: WeComQueriesContext,
  botWid: string,
  query: string
): Promise<{
  people: { userId: string; name: string }[]
  groups: { chatId: string; name: string }[]
}> {
  const cred = ctx.credentialsCache.get(botWid) ?? (await ctx.getCredential(botWid))
  const bot = ctx.findOrcaBot(cred?.botId)
  const needle = query.trim().toLowerCase()
  const peopleMap = new Map<string, string>()
  const groupsMap = new Map<string, string>()

  if (cred?.ownerUserId) {
    peopleMap.set(cred.ownerUserId, cred.ownerName || cred.ownerUserId)
  }
  for (const u of ctx.stateStore.listUsers(botWid)) {
    if (!peopleMap.has(u.userId)) {
      peopleMap.set(u.userId, u.name || u.userId)
    }
  }
  for (const m of bot?.members ?? []) {
    if (m.source !== 'wecom' || m.workspaceId !== botWid) {
      continue
    }
    if (m.kind === 'group') {
      groupsMap.set(m.id, m.name || m.id)
    } else {
      peopleMap.set(m.id, m.name || peopleMap.get(m.id) || m.id)
    }
  }
  for (const g of ctx.stateStore.listGroups(botWid)) {
    if (!groupsMap.has(g.chatId)) {
      groupsMap.set(g.chatId, g.name || g.chatId)
    }
  }
  const matches = (id: string, name: string) =>
    !needle || id.toLowerCase().includes(needle) || name.toLowerCase().includes(needle)
  return {
    people: [...peopleMap.entries()]
      .filter(([id, name]) => matches(id, name))
      .map(([userId, name]) => ({ userId, name })),
    groups: [...groupsMap.entries()]
      .filter(([id, name]) => matches(id, name))
      .map(([chatId, name]) => ({ chatId, name }))
  }
}

export async function findWeComOwnerPlace(
  ctx: WeComQueriesContext,
  botId: string
): Promise<OwnerPlaceTarget | null> {
  const candidates: { cred: WeComBotCredential; at: number }[] = []
  for (const cred of ctx.credentialsCache.values()) {
    if (cred.botId === botId && cred.ownerUserId) {
      // Rank by the owner's own DM activity (same convention as Telegram/Lark), not any group/event.
      candidates.push({ cred, at: ctx.stateStore.lastOwnerDmAt(cred.botWid) ?? 0 })
    }
  }
  if (candidates.length === 0) {
    const stored = await ctx.credentialStore.getBotsForBot(botId).catch(() => [])
    for (const cred of stored) {
      if (cred.ownerUserId) {
        candidates.push({ cred, at: 0 })
      }
    }
  }
  if (candidates.length === 0) {
    return null
  }
  candidates.sort((a, b) => b.at - a.at)
  const { cred, at } = candidates[0]!
  return {
    source: 'wecom',
    externalId: wecomConversationExternalId({
      botWid: cred.botWid,
      chatId: cred.ownerUserId!,
      kind: 'dm'
    }),
    label: 'WeCom DM',
    lastUsedAt: at
  }
}

export type WeComMarkdownPostResult = 'sent' | 'not_sent' | 'uncertain'

export async function wecomDiagnostics(
  ctx: WeComQueriesContext,
  botWid: string
): Promise<Record<string, unknown>> {
  const cred = await ctx.getCredential(botWid)
  const entry = ctx.managed.get(botWid)
  return {
    botWid,
    ...(cred ? { botId: cred.botId } : {}),
    connectionState: entry?.connectionState ?? 'disconnected',
    lastError: entry?.lastError ?? null,
    lastInboundMessageAt: entry?.lastInboundMessageAt ?? null,
    transportState: entry?.transport.state ?? null,
    ownerPaired: Boolean(cred?.ownerUserId),
    replyAccount: wecomReplyAccount(botWid)
  }
}

export async function postWeComMarkdownResult(
  ctx: WeComQueriesContext,
  externalId: string,
  text: string
): Promise<WeComMarkdownPostResult> {
  const parsed = parseWeComConversationExternalId(externalId)
  const transport = parsed ? ctx.getTransport(parsed.botWid) : null
  if (!parsed || !transport) {
    return 'not_sent'
  }
  const chunks = chunkWeComMarkdown(text)
  for (let i = 0; i < chunks.length; i += 1) {
    if (i > 0) {
      await wecomSendDelay(300)
    }
    try {
      await transport.sendMsg(parsed.chatId, parsed.kind === 'dm' ? 1 : 2, {
        msgtype: 'markdown',
        markdown: { content: chunks[i]! }
      })
    } catch (error) {
      console.warn('[wecom] postMarkdown failed', error instanceof Error ? error.message : error)
      // Explicit API rejection on the first chunk proves nothing was delivered; socket drops or
      // timeouts (and failures after earlier chunks succeeded) may already have reached the chat.
      const explicitRejection = error instanceof WeComApiError && error.errcode !== undefined
      return i === 0 && explicitRejection ? 'not_sent' : 'uncertain'
    }
  }
  return chunks.length > 0 ? 'sent' : 'not_sent'
}

export async function postWeComMarkdown(
  ctx: WeComQueriesContext,
  externalId: string,
  text: string
): Promise<boolean> {
  return (await postWeComMarkdownResult(ctx, externalId, text)) === 'sent'
}

export function listWeComSeenGroupRefs(
  stateStore: WeComStateStore,
  botWid: string
): { ref: string; label: string; lastSeenAt: number }[] {
  return stateStore
    .listGroups(botWid)
    .toSorted((a, b) => b.lastSeenAt - a.lastSeenAt)
    .map((g) => ({
      ref: wecomPlaceRef({ botWid, chatId: g.chatId, kind: 'group' }),
      label: `${g.name || g.chatId} (WeCom group)`,
      lastSeenAt: g.lastSeenAt
    }))
}

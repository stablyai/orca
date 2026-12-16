// A conversation's place as people name it, kept on its link so a bot's sidebar row can say where it is.
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorSource } from '../../shared/connectors/external-conversation-link'
import { DISCORD_SNOWFLAKE_PATTERN } from '../../shared/connector-bot-discord-contract'
import { isRefOf } from '../../shared/connector-place-names'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { ConnectorRefResolver } from '../connector-cloud/connector-ref-resolution'
import { findLink, type ExternalConversationLinkStore } from './external-conversation-links'
import { writeLinkFact } from './external-conversation-link-writes'
import type { ConversationKey } from './external-conversation-types'

export type ConversationPlaceAsker = Pick<ConnectorAsker, 'userId' | 'name'>

export type ConversationPlaceLookup = {
  key: ConversationKey
  botId: string
  place: ConnectorAsker['place']
  asker?: ConversationPlaceAsker
}

/** Resolves a conversation's place name asynchronously when the delivery itself doesn't carry one. */
export type ConversationPlaceNamer = (lookup: ConversationPlaceLookup) => Promise<string | null>

const GITHUB_REPO_THREAD = /^[^/]+\/([^/#]+#\d+)$/
const TELEGRAM_BOT_HANDLE_FALLBACK = /^@[A-Za-z0-9_]+$/
const MAX_PLACE_LABEL_LENGTH = 120
const CLOUD_PLACE_CACHE_TTL_MS = 10 * 60_000
const CLOUD_PLACE_CACHE_MAX = 500

function cleanPlaceLabel(raw: string | null | undefined): string | null {
  const cleaned = raw
    ?.replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) {
    return null
  }
  return sliceAtCodeUnitLimit(cleaned, MAX_PLACE_LABEL_LENGTH)
}

function formatDiscordChannelLabel(label: string): string {
  return !label.startsWith('#') && !/\s/.test(label) ? `#${label}` : label
}

function isChannelPlace(place: ConnectorAsker['place']): boolean {
  return place.kind !== 'direct_message' && place.kind !== 'group_message'
}

/** The asker's place as people name it from data already in the delivery; null when an async lookup
 *  is needed or no human name is available. */
export function conversationPlaceLabel(
  source: ConnectorSource,
  place: ConnectorAsker['place'],
  asker?: ConversationPlaceAsker
): string | null {
  switch (source) {
    case 'github': {
      if (!isChannelPlace(place)) {
        return null
      }
      // owner/repo#12 reads as repo#12.
      return cleanPlaceLabel(GITHUB_REPO_THREAD.exec(place.id)?.[1] ?? place.id)
    }
    case 'linear':
      return isChannelPlace(place) ? cleanPlaceLabel(place.id) : null
    case 'slack':
      // Slack channels are named through the cloud's ref resolver; DMs keep today's look.
      return null
    case 'telegram': {
      if (place.kind === 'direct_message') {
        const name = cleanPlaceLabel(asker?.name)
        return name && name !== 'Someone' ? name : null
      }
      const title = cleanPlaceLabel(place.id)
      // When a group lacks a title, telegram-bridge falls back to @botUsername; don't show that as a place.
      return title && !TELEGRAM_BOT_HANDLE_FALLBACK.test(title) ? title : null
    }
    case 'imessage': {
      const name = cleanPlaceLabel(asker?.name)
      if (name && !isRefOf('imessage', name)) {
        return name
      }
      const id = cleanPlaceLabel(place.id)
      return id && !isRefOf('imessage', id) ? id : null
    }
    case 'discord': {
      if (!isChannelPlace(place)) {
        const name = cleanPlaceLabel(asker?.name)
        return name && !DISCORD_SNOWFLAKE_PATTERN.test(name) ? name : null
      }
      const id = cleanPlaceLabel(place.id)
      if (!id || DISCORD_SNOWFLAKE_PATTERN.test(id) || isRefOf('discord', id)) {
        return null
      }
      return formatDiscordChannelLabel(id)
    }
    case 'lark': {
      if (place.kind !== 'direct_message') {
        return null
      }
      const name = cleanPlaceLabel(asker?.name)
      return name && name !== asker?.userId && !name.startsWith('ou_') ? name : null
    }
  }
}

function needsAsyncLookup(source: ConnectorSource, place: ConnectorAsker['place']): boolean {
  if (source === 'lark') {
    return true
  }
  return (source === 'slack' || source === 'discord') && isChannelPlace(place)
}

/** Named once: uses delivery data first, falling back to an async cached lookup when needed. */
export async function nameConversationPlace(
  key: ConversationKey,
  place: ConnectorAsker['place'],
  botId: string,
  namePlace: ConversationPlaceNamer | undefined,
  asker?: ConversationPlaceAsker
): Promise<string | null> {
  const known = conversationPlaceLabel(key.source, place, asker)
  if (known) {
    return known
  }
  if (!namePlace || !needsAsyncLookup(key.source, place)) {
    return null
  }
  const looked = await namePlace({ key, botId, place, asker }).catch(() => null)
  const cleaned = cleanPlaceLabel(looked)
  if (!cleaned) {
    return null
  }
  return key.source === 'discord' && isChannelPlace(place)
    ? formatDiscordChannelLabel(cleaned)
    : cleaned
}

/** Caches cloud channel lookups (Slack & Discord) with TTL and in-flight dedup; errors are not cached. */
export function createCachedCloudPlaceNamer(
  getResolver: () => ConnectorRefResolver | null,
  now: () => number = Date.now
): ConversationPlaceNamer {
  const cache = new Map<string, { label: string; at: number }>()
  const inFlight = new Map<string, Promise<string | null>>()
  return ({ key, botId, place }) => {
    if ((key.source !== 'slack' && key.source !== 'discord') || !isChannelPlace(place)) {
      return Promise.resolve(null)
    }
    const cacheKey = `${key.source}:${botId}:${place.id}`
    const ts = now()
    const cached = cache.get(cacheKey)
    if (cached && ts - cached.at < CLOUD_PLACE_CACHE_TTL_MS) {
      return Promise.resolve(cached.label)
    }
    const existing = inFlight.get(cacheKey)
    if (existing) {
      return existing
    }
    const resolve = getResolver()
    if (!resolve) {
      return Promise.resolve(null)
    }
    const source = key.source
    const pending = resolve(botId, source, 'place', place.id)
      .then((resolved) => {
        const label = cleanPlaceLabel(resolved.label)
        if (
          !label ||
          isRefOf(source, label) ||
          (source === 'discord' && DISCORD_SNOWFLAKE_PATTERN.test(label))
        ) {
          return null
        }
        cache.delete(cacheKey)
        cache.set(cacheKey, { label, at: ts })
        while (cache.size > CLOUD_PLACE_CACHE_MAX) {
          const oldest = cache.keys().next().value
          if (oldest === undefined) {
            break
          }
          cache.delete(oldest)
        }
        return label
      })
      .catch(() => null)
      .finally(() => {
        if (inFlight.get(cacheKey) === pending) {
          inFlight.delete(cacheKey)
        }
      })
    inFlight.set(cacheKey, pending)
    return pending
  }
}

export type LarkPlaceNameResolver = (
  externalId: string,
  place: ConnectorAsker['place'],
  senderOpenId?: string
) => Promise<string | null>

/** Runtime place namer shared by all connectors: Feishu/Lark via local host, Slack/Discord via cached cloud refs. */
export function createRuntimePlaceNamer(runtime: {
  getConnectorCloud?: () => { refResolver(): ConnectorRefResolver | null } | null
  larkHost?: { resolvePlaceName?: LarkPlaceNameResolver } | null
}): ConversationPlaceNamer {
  const cloud = createCachedCloudPlaceNamer(
    () => runtime.getConnectorCloud?.()?.refResolver() ?? null
  )
  return (lookup) =>
    lookup.key.source === 'lark'
      ? (runtime.larkHost?.resolvePlaceName?.(
          lookup.key.externalId,
          lookup.place,
          lookup.asker?.userId
        ) ?? Promise.resolve(null))
      : cloud(lookup)
}

/** A bot's conversation keeps where it is, for its sidebar row; looked up once per conversation. */
export async function nameLinkedPlace(
  deps: {
    store: ExternalConversationLinkStore
    namePlace?: ConversationPlaceNamer
    onLinked?: () => void
  },
  key: ConversationKey,
  botId: string,
  place: ConnectorAsker['place'],
  signal: AbortSignal,
  asker?: ConversationPlaceAsker
): Promise<void> {
  if (findLink(deps.store, key)?.link.place) {
    return
  }
  const label = await nameConversationPlace(key, place, botId, deps.namePlace, asker)
  if (label && !signal.aborted && writeLinkFact(deps.store, key, { place: label })) {
    deps.onLinked?.()
  }
}

// A conversation's place as people name it, kept on its link so a bot's sidebar row can say where it is.
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorSource } from '../../shared/connectors/external-conversation-link'
import { DISCORD_SNOWFLAKE_PATTERN } from '../../shared/connector-bot-discord-contract'
import { listsTeams } from '#shared/connector-cloud-features'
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
const PLACE_CACHE_HIT_TTL_MS = 10 * 60_000
const PLACE_CACHE_MISS_TTL_MS = 5 * 60_000
const PLACE_CACHE_MAX = 500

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
    case 'imessage':
    case 'lark':
    case 'wecom':
    case 'teams':
      // Slack, Teams & Lark resolve async via cached lookups (Lark DMs from local metadata); iMessage shows an icon only.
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
  }
}

type CloudNamedSource = 'slack' | 'discord' | 'teams'

const isCloudNamed = (source: ConnectorSource): source is CloudNamedSource =>
  source === 'slack' || source === 'discord' || source === 'teams'

function needsAsyncLookup(source: ConnectorSource, place: ConnectorAsker['place']): boolean {
  if (source === 'lark') {
    return true
  }
  return isCloudNamed(source) && isChannelPlace(place)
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

/** Caches async place-name lookups with in-flight dedup and brief negative caching on miss/error. */
export class PlaceNameCache {
  private readonly entries = new Map<string, { value: string | null; at: number }>()
  private readonly inFlight = new Map<string, Promise<string | null>>()

  resolve(
    key: string,
    load: () => Promise<string | null> | null,
    now = Date.now()
  ): Promise<string | null> {
    const cached = this.entries.get(key)
    if (cached) {
      const ttl = cached.value === null ? PLACE_CACHE_MISS_TTL_MS : PLACE_CACHE_HIT_TTL_MS
      if (now - cached.at < ttl) {
        return Promise.resolve(cached.value)
      }
    }
    const existing = this.inFlight.get(key)
    if (existing) {
      return existing
    }
    const started = load()
    if (!started) {
      return Promise.resolve(null)
    }
    const pending = started
      .then(
        (value) => value ?? null,
        () => null
      )
      .then((value) => {
        if (this.inFlight.get(key) !== pending) {
          return value
        }
        this.entries.delete(key)
        this.entries.set(key, { value, at: now })
        while (this.entries.size > PLACE_CACHE_MAX) {
          const oldest = this.entries.keys().next().value
          if (oldest === undefined) {
            break
          }
          this.entries.delete(oldest)
        }
        return value
      })
      .finally(() => {
        if (this.inFlight.get(key) === pending) {
          this.inFlight.delete(key)
        }
      })
    this.inFlight.set(key, pending)
    return pending
  }

  clearPrefix(prefix: string): void {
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

/** Caches cloud channel lookups (Slack, Discord & Teams) with TTL, in-flight dedup, and 5-minute negative caching. */
export function createCachedCloudPlaceNamer(
  getResolver: () => ConnectorRefResolver | null,
  now: () => number = Date.now
): ConversationPlaceNamer {
  const cache = new PlaceNameCache()
  return ({ key, botId, place }) => {
    const { source } = key
    if (!isCloudNamed(source) || !isChannelPlace(place)) {
      return Promise.resolve(null)
    }
    return cache.resolve(
      `${source}:${botId}:${place.id}`,
      () => {
        const resolve = getResolver()
        if (!resolve) {
          return null
        }
        return resolve(botId, source, 'place', place.id).then((resolved) => {
          const label = cleanPlaceLabel(resolved.label)
          return !label ||
            isRefOf(source, label) ||
            (source === 'discord' && DISCORD_SNOWFLAKE_PATTERN.test(label))
            ? null
            : label
        })
      },
      now()
    )
  }
}

export type LarkPlaceNameResolver = (
  externalId: string,
  place: ConnectorAsker['place'],
  senderOpenId?: string
) => Promise<string | null>

/** Runtime place namer shared by all connectors: Feishu/Lark via local host, Slack/Discord/Teams via cached cloud refs. */
export function createRuntimePlaceNamer(runtime: {
  parts: {
    bots: {
      getConnectorCloud?: () => {
        refResolver(): ConnectorRefResolver | null
        cloudFeatures(): ReadonlySet<string> | null
      } | null
      larkHost?: { placeNames?: { resolve: LarkPlaceNameResolver } } | null
    }
  }
}): ConversationPlaceNamer {
  const getCloud = () => runtime.parts.bots.getConnectorCloud?.()
  const cloud = createCachedCloudPlaceNamer(() => getCloud()?.refResolver() ?? null)
  return (lookup) => {
    // While Teams is off for the account, nothing of it is sent.
    if (lookup.key.source === 'teams' && !listsTeams(getCloud()?.cloudFeatures())) {
      return Promise.resolve(null)
    }
    return lookup.key.source === 'lark'
      ? (runtime.parts.bots.larkHost?.placeNames?.resolve(
          lookup.key.externalId,
          lookup.place,
          lookup.asker?.userId
        ) ?? Promise.resolve(null))
      : cloud(lookup)
  }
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

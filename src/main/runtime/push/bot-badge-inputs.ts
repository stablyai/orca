// Bot badge subtotal fingerprinting and botsChanged notice parsing.
import type { BotItemsStale } from '../../../shared/bot-types'
import {
  BOT_CHANGE_KINDS,
  type BotNeedsYouCounts
} from '../../../shared/bots/core/bot-change-scope'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'

const KNOWN_BOT_CHANGE_KINDS: ReadonlySet<string> = new Set(BOT_CHANGE_KINDS)

export type BotBadgeSource = {
  bots?: {
    enabled?: () => boolean
    list?: () => readonly { id: string; itemsStale?: BotItemsStale }[]
  }
}

export type BotInputsState = {
  botsEnabled: boolean
  botsSignature: string | null
  includeBots: boolean
}

export type CachedBotSubtotal = {
  total: number
  at: number
  staleAt: number | null
  botsEnabled?: boolean
  botsSignature?: string | null
}

export function readBotInputsState(source: BotBadgeSource): BotInputsState {
  const botsEnabled = source.bots?.enabled?.() !== false
  if (!botsEnabled) {
    return { botsEnabled: false, botsSignature: '', includeBots: false }
  }
  const listed = source.bots?.list?.()
  const botsSignature =
    listed === undefined
      ? null
      : listed
          .map((bot) => `${bot.id}:${bot.itemsStale ?? ''}`)
          .sort()
          .join(',')
  return {
    botsEnabled: true,
    botsSignature,
    includeBots: listed === undefined || listed.length > 0
  }
}

function sumBotNeedsYouCounts(counts: Readonly<Record<string, number>>): number {
  let total = 0
  for (const value of Object.values(counts)) {
    if (value > 0) {
      total += value
    }
  }
  return total
}

export function summarizeBotNeedsYouCounts(
  counts: BotNeedsYouCounts,
  state?: Pick<BotInputsState, 'botsEnabled' | 'botsSignature'>
): CachedBotSubtotal {
  const staleAt =
    typeof counts.staleInMs === 'number' && Number.isFinite(counts.staleInMs)
      ? counts.at + counts.staleInMs
      : null
  return {
    total: sumBotNeedsYouCounts(counts.counts),
    at: counts.at,
    staleAt,
    ...(state ? { botsEnabled: state.botsEnabled, botsSignature: state.botsSignature } : {})
  }
}

/** Classifies a botsChanged notice by kind without scanning the bot roster. */
export function classifyBotsChangedBadgeEvent(
  event: Extract<RuntimeClientEvent, { type: 'botsChanged' }>
): {
  hasSubtotal: boolean
  needsInvalidation: boolean
  checkBotMetadata: boolean
  notifyAccess: boolean
} {
  const hasSubtotal = event.needsYou !== undefined
  const kinds = event.kinds
  if (!kinds || kinds.length === 0) {
    return {
      hasSubtotal,
      needsInvalidation: !hasSubtotal,
      checkBotMetadata: false,
      notifyAccess: false
    }
  }
  let hasItemsOrUnknown = false
  let checkBotMetadata = false
  let notifyAccess = false
  for (const kind of kinds) {
    if (kind === 'items' || !KNOWN_BOT_CHANGE_KINDS.has(kind)) {
      hasItemsOrUnknown = true
    } else if (kind === 'bot') {
      checkBotMetadata = true
    } else if (kind === 'access') {
      notifyAccess = true
    }
  }
  return {
    hasSubtotal,
    needsInvalidation: hasItemsOrUnknown && !hasSubtotal,
    checkBotMetadata: checkBotMetadata && !hasSubtotal,
    notifyAccess
  }
}

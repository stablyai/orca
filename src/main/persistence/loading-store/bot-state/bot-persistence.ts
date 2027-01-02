import type { Bot } from '../../../../shared/bot-types'
import { splitBotsByOlderBuildSupport } from '../../../../shared/bots/sharing/bot-older-build-support'
import {
  assertMembersKept,
  removeBotShares,
  splitBotShares,
  withStoredBotShares,
  type BotShareStore
} from '../../../../shared/bots/sharing/bot-share-store'
import {
  isImmutableBotSnapshot,
  markImmutableBotSnapshot,
  orderBotsBySavedOrder
} from '../../../../shared/bots/core/bot-lookup-index'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import { revokeAgentSessionPublicationFences } from '../../../runtime/agent-session/agent-session-publication-fence'
import type { BotOfferRows } from '../../../../shared/rpc-contract/bot-remote-offer-params'
import type {
  BotArrivalState,
  BotDeparture,
  BotHandOver,
  BotOwnerOffer,
  BotMark,
  BotOldOwner
} from '#shared/bots/move/bot-move'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

type BotRuntime = Pick<StoreRuntimeState, 'state'>

/** The profile domains a bot write changes. */
const BOT_SAVE_DOMAINS = [
  'bots',
  'botsNewerAgents',
  'botsOverLimits',
  'botsUnreadable',
  'botOrder',
  'botShares',
  'botsPermissionDefaultMigrated'
] as const

type CachedBots = {
  bots: readonly Bot[] | undefined
  botsNewerAgents: readonly Bot[] | undefined
  botsOverLimits: readonly Bot[] | undefined
  botOrder: readonly string[] | undefined
  botShares: BotShareStore | undefined
  botsLength: number
  newerLength: number
  overLimitsLength: number
  orderLength: number
  botsSnapshot: readonly Bot[]
  newerSnapshot: readonly Bot[]
  overLimitsSnapshot: readonly Bot[]
  orderSnapshot: readonly string[]
  ordered: Bot[]
}

function snapshotOf<T>(items: readonly T[] | undefined): readonly T[] {
  if (!items) {
    return []
  }
  return isImmutableBotSnapshot(items) ? items : [...items]
}

function sameSnapshot<T>(
  source: readonly T[] | undefined,
  snapshot: readonly T[],
  expectedLength: number
): boolean {
  if (!source) {
    return expectedLength === 0
  }
  if (source.length !== expectedLength) {
    return false
  }
  if (isImmutableBotSnapshot(source)) {
    return true
  }
  return source.every((entry, index) => entry === snapshot[index])
}

export class BotPersistence {
  private cached: CachedBots | null = null

  constructor(
    private readonly runtime: BotRuntime,
    private readonly scheduling: WriteSchedulingOperations
  ) {}

  getBotOfferRow<K extends keyof BotOfferRows>(kind: K, key: string): BotOfferRows[K] | undefined {
    const state: Record<string, unknown> = this.runtime.state
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each domain prefix is written with its corresponding BotOfferRows type.
    return state[`${kind}:${key}`] as BotOfferRows[K] | undefined
  }

  /** The moves here that still have something to do. */
  getBotArrivals(): BotArrivalState[] {
    return this.botOfferRows('botArrival').flatMap(([, row]) => (row.path ? [row] : []))
  }

  /** The moves that brought this bot here. */
  getArrivedMoves(botId: string): BotArrivalState[] {
    return this.botOfferRows('botArrival').flatMap(([, row]) =>
      row.move.botId === botId && row.state === 'arrived' ? [row] : []
    )
  }

  /** By bot. */
  getBotMarks(): [string, BotMark][] {
    return this.botOfferRows('botMark')
  }

  /** By bot. */
  getBotDepartures(): [string, BotDeparture][] {
    return this.botOfferRows('botDeparture')
  }

  /** By bot: those that are still somebody else's than the account signed in here. */
  getBotOldOwners(): [string, BotOldOwner][] {
    return this.botOfferRows('botOldOwner')
  }

  /** The bots of the account signed in here, or to be: none that is still another owner's. */
  getOurBots(): Bot[] {
    const others = new Set(this.getBotOldOwners().map(([id]) => id))
    return others.size > 0 ? this.getBots().filter(({ id }) => !others.has(id)) : this.getBots()
  }

  /** By move. */
  getBotHandOvers(): BotHandOver[] {
    return this.botOfferRows('botHandOver').map(([, row]) => row)
  }

  /** By bot. */
  getBotOwnerOffers(): [string, BotOwnerOffer][] {
    return this.botOfferRows('botOwnerOffer')
  }

  /** The bots that are being moved and are not decided. */
  getLeavingBots(): ReadonlySet<string> {
    return new Set(
      this.getBotDepartures().flatMap(([id, { state }]) => (state === 'gone' ? [] : [id]))
    )
  }

  /** Bots another computer has now. Whatever finds a bot missing asks here whether it was deleted. */
  getGoneBots(): ReadonlySet<string> {
    return new Set(
      this.getBotDepartures().flatMap(([id, { state }]) => (state === 'gone' ? [id] : []))
    )
  }

  /** Something of a move or a hand-over is left to do at the next start. */
  hasCutMove(): boolean {
    return (
      this.getBotDepartures().some(
        ([, { state, chatsEnded }]) => state !== 'gone' || !chatsEnded
      ) ||
      this.getBotOldOwners().length > 0 ||
      this.getBotArrivals().some(({ path }) => path !== undefined)
    )
  }

  /** Every bot whose folder and workspace no clean-up may take: also those another computer has now. */
  getBotsWithHome(): Bot[] {
    return this.getBotsIncludingPending().concat(
      this.getBotDepartures().flatMap(([, { bot, state }]) =>
        bot && state === 'gone' ? [bot] : []
      )
    )
  }

  private botOfferRows<K extends keyof BotOfferRows>(kind: K): [string, BotOfferRows[K]][] {
    return Object.keys(this.runtime.state).flatMap((domain): [string, BotOfferRows[K]][] => {
      const key = domain.startsWith(`${kind}:`) ? domain.slice(kind.length + 1) : ''
      const row = key ? this.getBotOfferRow(kind, key) : undefined
      return row ? [[key, row]] : []
    })
  }

  saveBotOfferRow<K extends keyof BotOfferRows>(kind: K, key: string, row?: BotOfferRows[K]): void {
    const { runtime, scheduling } = this
    const domain = `${kind}:${key}`
    const state: Record<string, unknown> = runtime.state
    if (row) {
      state[domain] = row
    } else {
      delete state[domain]
    }
    scheduling.scheduleSave([domain])
  }

  saveBotOfferDraft(draft: Bot | { botId: string }): void {
    const { runtime, scheduling } = this
    const drafts = { ...runtime.state.botOfferDrafts }
    if ('botId' in draft) {
      delete drafts[draft.botId]
    } else {
      drafts[draft.id] = draft
    }
    runtime.state.botOfferDrafts = drafts
    scheduling.scheduleSave(['botOfferDrafts'])
  }

  getBotsIncludingPending(): Bot[] {
    const bots = this.getBots()
    const drafts = this.runtime.state.botOfferDrafts
    return drafts ? bots.concat(Object.values(drafts)) : bots
  }

  /** Also by a saved bot this version can't read, which a later one may bring back. */
  hasBotId(botId: string): boolean {
    const { botsUnreadable } = this.runtime.state
    return (
      this.getBotsIncludingPending().some((bot) => bot.id === botId) ||
      (Array.isArray(botsUnreadable) &&
        botsUnreadable.some((raw) => isPlainRecord(raw) && raw.id === botId))
    )
  }

  getBots(): Bot[] {
    const { state } = this.runtime
    const { bots, botsNewerAgents, botsOverLimits, botOrder, botShares } = state
    const { cached } = this
    if (
      cached &&
      cached.bots === bots &&
      cached.botShares === botShares &&
      cached.botsNewerAgents === botsNewerAgents &&
      cached.botsOverLimits === botsOverLimits &&
      cached.botOrder === botOrder &&
      sameSnapshot(bots, cached.botsSnapshot, cached.botsLength) &&
      sameSnapshot(botsNewerAgents, cached.newerSnapshot, cached.newerLength) &&
      sameSnapshot(botsOverLimits, cached.overLimitsSnapshot, cached.overLimitsLength) &&
      sameSnapshot(botOrder, cached.orderSnapshot, cached.orderLength)
    ) {
      return cached.ordered
    }
    const botsLength = bots?.length ?? 0
    const newerLength = botsNewerAgents?.length ?? 0
    const overLimitsLength = botsOverLimits?.length ?? 0
    const orderLength = botOrder?.length ?? 0
    let ordered: Bot[]
    if (newerLength === 0 && overLimitsLength === 0 && !botOrder) {
      ordered = bots ? (isImmutableBotSnapshot(bots) ? bots : [...bots]) : []
    } else {
      const all = [...(bots ?? []), ...(botsNewerAgents ?? []), ...(botsOverLimits ?? [])]
      ordered = botOrder ? orderBotsBySavedOrder(all, botOrder) : all
    }
    // Records are saved without shares; each agent's come from the share store.
    if (botShares !== undefined) {
      ordered = ordered.map((bot) => withStoredBotShares(bot, botShares))
    }
    markImmutableBotSnapshot(ordered)
    this.cached = {
      bots,
      botsNewerAgents,
      botsOverLimits,
      botOrder,
      botShares,
      botsLength,
      newerLength,
      overLimitsLength,
      orderLength,
      botsSnapshot: snapshotOf(bots),
      newerSnapshot: snapshotOf(botsNewerAgents),
      overLimitsSnapshot: snapshotOf(botsOverLimits),
      orderSnapshot: snapshotOf(botOrder),
      ordered
    }
    return ordered
  }

  private setBots(bots: Bot[]): void {
    const { state } = this.runtime
    // The one place shares leave agent records: an older build saves records without fields it
    // doesn't know, and leaves the share store alone.
    const { records, store: botShares } = splitBotShares(bots, state.botShares)
    if (botShares !== undefined) {
      state.botShares = botShares
    } else {
      delete state.botShares
    }
    // What the next load reads back, never shares this save didn't keep.
    const ordered = markImmutableBotSnapshot(
      records.map((bot) => withStoredBotShares(bot, botShares))
    )
    const { readable, newer, overLimits } = splitBotsByOlderBuildSupport(records)
    const keptApart = newer.length + overLimits.length > 0
    const botsNewerAgents = newer.length > 0 ? markImmutableBotSnapshot(newer) : undefined
    const botsOverLimits = overLimits.length > 0 ? markImmutableBotSnapshot(overLimits) : undefined
    const botOrder = keptApart ? markImmutableBotSnapshot(bots.map((bot) => bot.id)) : undefined
    state.bots = markImmutableBotSnapshot(readable)
    if (botsNewerAgents) {
      state.botsNewerAgents = botsNewerAgents
    } else {
      delete state.botsNewerAgents
    }
    if (botsOverLimits) {
      state.botsOverLimits = botsOverLimits
    } else {
      delete state.botsOverLimits
    }
    if (botOrder) {
      state.botOrder = botOrder
    } else {
      delete state.botOrder
    }
    this.cached = {
      bots: readable,
      botsNewerAgents,
      botsOverLimits,
      botOrder,
      botShares,
      botsLength: readable.length,
      newerLength: newer.length,
      overLimitsLength: overLimits.length,
      orderLength: botOrder?.length ?? 0,
      botsSnapshot: readable,
      newerSnapshot: newer,
      overLimitsSnapshot: overLimits,
      orderSnapshot: botOrder ?? [],
      ordered
    }
  }

  /** Replaces each by id in place, or appends, in one write: the cloud's older hello takes the
   *  first bots in this order. */
  saveBot(...saved: Bot[]): void {
    const before = this.getBots()
    for (const bot of saved) {
      assertMembersKept(
        before.find(({ id }) => id === bot.id),
        bot,
        this.runtime.state.botShares
      )
    }
    revokeAgentSessionPublicationFences(saved.map((bot) => JSON.stringify(['bot', bot.id])))
    const { runtime, scheduling } = this
    const byId = new Map(saved.map((bot) => [bot.id, bot]))
    const added = new Map(byId)
    const bots = before.map((entry) => {
      added.delete(entry.id)
      return byId.get(entry.id) ?? entry
    })
    this.setBots(added.size > 0 ? [...bots, ...added.values()] : bots)
    runtime.state.botsPermissionDefaultMigrated = true
    scheduling.scheduleSave(BOT_SAVE_DOMAINS)
  }

  removeBot(bot: Pick<Bot, 'id' | 'hostId'>): boolean {
    const { scheduling } = this
    const bots = this.getBots()
    const remaining = bots.filter((entry) => entry.id !== bot.id || entry.hostId !== bot.hostId)
    if (remaining.length === bots.length) {
      return false
    }
    revokeAgentSessionPublicationFences([JSON.stringify(['bot', bot.id])])
    const { state } = this.runtime
    if (Array.isArray(state.botsUnreadable)) {
      // A later build that can read the rejected copy must not resurrect a deleted bot.
      const kept = state.botsUnreadable.filter(
        (raw) => !(isPlainRecord(raw) && raw.id === bot.id && raw.hostId === bot.hostId)
      )
      if (kept.length > 0) {
        state.botsUnreadable = kept
      } else {
        delete state.botsUnreadable
      }
    }
    if (!remaining.some((entry) => entry.id === bot.id)) {
      const botShares = removeBotShares(state.botShares, bot.id)
      if (botShares === undefined) {
        delete state.botShares
      } else {
        state.botShares = botShares
      }
    }
    this.setBots(remaining)
    scheduling.scheduleSave(BOT_SAVE_DOMAINS)
    return true
  }
}

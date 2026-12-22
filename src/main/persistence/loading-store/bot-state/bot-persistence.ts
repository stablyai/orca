import type { Bot } from '../../../../shared/bot-types'
import { splitBotsByOlderBuildSupport } from '../../../../shared/bots/bot-older-build-support'
import {
  removeBotShares,
  splitBotShares,
  withStoredBotShares,
  type BotShareStore
} from '../../../../shared/bots/bot-share-store'
import {
  isImmutableBotSnapshot,
  markImmutableBotSnapshot,
  orderBotsBySavedOrder
} from '../../../../shared/bots/bot-lookup-index'
import type { StoreRuntimeState } from '../store-runtime-state'
import { isRecord } from '../../../../shared/orcad-migration/orcad-migration-manifest-fields'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import { afterPrimaryStateWrite } from '../profile-writing/primary-state-write-runtime'
import { scheduleSave } from '../profile-writing/write-scheduling'
import { revokeAgentSessionPublicationFences } from '../../../runtime/agent-session/agent-session-publication-fence'
import type { BotOfferRows } from '../../../../shared/rpc-contract/bot-remote-offer-params'

type BotRuntime = Pick<
  StoreRuntimeState,
  'state' | 'lastDurableWriteGeneration' | 'writeGeneration' | 'pendingDurabilityCallbacks'
>

/** The profile domains a bot write changes. */
const BOT_SAVE_DOMAINS = [
  'bots',
  'botsNewerAgents',
  'botsUnreadable',
  'botOrder',
  'botShares',
  'botsPermissionDefaultMigrated'
] as const

type CachedBots = {
  bots: readonly Bot[] | undefined
  botsNewerAgents: readonly Bot[] | undefined
  botOrder: readonly string[] | undefined
  botShares: BotShareStore | undefined
  botsLength: number
  newerLength: number
  orderLength: number
  botsSnapshot: readonly Bot[]
  newerSnapshot: readonly Bot[]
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

const botPersistenceContext = Symbol('BotPersistence')
type PrepareBotUpdate = (previous: Bot, next: Bot) => Promise<() => Promise<void>> | undefined
type BotPersistenceContext = {
  runtime: BotRuntime
  scheduling: WriteSchedulingOperations
  cached: CachedBots | null
  beforeUpdate?: PrepareBotUpdate
}

export class BotPersistence {
  readonly [botPersistenceContext]: BotPersistenceContext

  constructor(runtime: BotRuntime, scheduling: WriteSchedulingOperations) {
    this[botPersistenceContext] = { runtime, scheduling, cached: null }
  }

  getBotOfferRow<K extends keyof BotOfferRows>(kind: K, key: string): BotOfferRows[K] | undefined {
    const state: Record<string, unknown> = this[botPersistenceContext].runtime.state
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each domain prefix is written with its corresponding BotOfferRows type.
    return state[`${kind}:${key}`] as BotOfferRows[K] | undefined
  }

  saveBotOfferRow<K extends keyof BotOfferRows>(kind: K, key: string, row?: BotOfferRows[K]): void {
    const { runtime, scheduling } = this[botPersistenceContext]
    const domain = `${kind}:${key}`
    const state: Record<string, unknown> = runtime.state
    if (row) {
      state[domain] = row
    } else {
      delete state[domain]
    }
    scheduleSave(scheduling, [domain])
  }

  saveBotOfferDraft(draft: Bot | { botId: string }): void {
    const { runtime, scheduling } = this[botPersistenceContext]
    const drafts = { ...runtime.state.botOfferDrafts }
    if ('botId' in draft) {
      delete drafts[draft.botId]
    } else {
      drafts[draft.id] = draft
    }
    runtime.state.botOfferDrafts = drafts
    scheduleSave(scheduling, ['botOfferDrafts'])
  }

  getBotsIncludingPending(): Bot[] {
    const bots = this.getBots()
    const drafts = this[botPersistenceContext].runtime.state.botOfferDrafts
    return drafts ? bots.concat(Object.values(drafts)) : bots
  }

  getBots(): Bot[] {
    const context = this[botPersistenceContext]
    const { state } = context.runtime
    const { bots, botsNewerAgents, botOrder, botShares } = state
    const { cached } = context
    if (
      cached &&
      cached.bots === bots &&
      cached.botShares === botShares &&
      cached.botsNewerAgents === botsNewerAgents &&
      cached.botOrder === botOrder &&
      sameSnapshot(bots, cached.botsSnapshot, cached.botsLength) &&
      sameSnapshot(botsNewerAgents, cached.newerSnapshot, cached.newerLength) &&
      sameSnapshot(botOrder, cached.orderSnapshot, cached.orderLength)
    ) {
      return cached.ordered
    }
    const botsLength = bots?.length ?? 0
    const newerLength = botsNewerAgents?.length ?? 0
    const orderLength = botOrder?.length ?? 0
    let ordered: Bot[]
    if (newerLength === 0 && !botOrder) {
      ordered = bots ? (isImmutableBotSnapshot(bots) ? bots : [...bots]) : []
    } else {
      const all = [...(bots ?? []), ...(botsNewerAgents ?? [])]
      ordered = botOrder ? orderBotsBySavedOrder(all, botOrder) : all
    }
    // Records are saved without shares; each agent's come from the share store.
    if (botShares !== undefined) {
      ordered = ordered.map((bot) => withStoredBotShares(bot, botShares))
    }
    markImmutableBotSnapshot(ordered)
    context.cached = {
      bots,
      botsNewerAgents,
      botOrder,
      botShares,
      botsLength,
      newerLength,
      orderLength,
      botsSnapshot: snapshotOf(bots),
      newerSnapshot: snapshotOf(botsNewerAgents),
      orderSnapshot: snapshotOf(botOrder),
      ordered
    }
    return ordered
  }

  private setBots(bots: Bot[]): void {
    const context = this[botPersistenceContext]
    const { state } = context.runtime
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
    const { readable, newer } = splitBotsByOlderBuildSupport(records)
    markImmutableBotSnapshot(readable)
    state.bots = readable
    if (newer.length > 0) {
      const botOrder = markImmutableBotSnapshot(bots.map((bot) => bot.id))
      markImmutableBotSnapshot(newer)
      state.botsNewerAgents = newer
      state.botOrder = botOrder
      context.cached = {
        bots: readable,
        botsNewerAgents: newer,
        botOrder,
        botShares,
        botsLength: readable.length,
        newerLength: newer.length,
        orderLength: botOrder.length,
        botsSnapshot: readable,
        newerSnapshot: newer,
        orderSnapshot: botOrder,
        ordered
      }
    } else {
      delete state.botsNewerAgents
      delete state.botOrder
      context.cached = {
        bots: readable,
        botsNewerAgents: undefined,
        botOrder: undefined,
        botShares,
        botsLength: readable.length,
        newerLength: 0,
        orderLength: 0,
        botsSnapshot: readable,
        newerSnapshot: [],
        orderSnapshot: [],
        ordered
      }
    }
  }

  /** A host may need to protect a related record before changing a bot's saved launch. */
  beforeBotUpdate(prepare: PrepareBotUpdate): () => void {
    const context = this[botPersistenceContext]
    context.beforeUpdate = prepare
    return () => {
      if (context.beforeUpdate === prepare) {
        delete context.beforeUpdate
      }
    }
  }

  prepareBotUpdate(
    previous: Bot,
    next: Bot
  ): Promise<(durable: boolean) => Promise<void>> | undefined {
    const { beforeUpdate, runtime } = this[botPersistenceContext]
    return beforeUpdate?.(previous, next)?.then((release) => async (durable) => {
      if (durable) {
        await release()
      } else {
        afterPrimaryStateWrite(runtime, () => {
          void release().catch(() => console.warn('[bots] could not finish a deferred bot update'))
        })
      }
    })
  }

  /** Replaces each by id in place, or appends, in one write: the cloud's older hello takes the
   *  first bots in this order. */
  saveBot(...saved: Bot[]): void {
    revokeAgentSessionPublicationFences(saved.map((bot) => JSON.stringify(['bot', bot.id])))
    const { runtime, scheduling } = this[botPersistenceContext]
    const byId = new Map(saved.map((bot) => [bot.id, bot]))
    const added = new Map(byId)
    const bots = this.getBots().map((entry) => {
      added.delete(entry.id)
      return byId.get(entry.id) ?? entry
    })
    this.setBots(added.size > 0 ? [...bots, ...added.values()] : bots)
    runtime.state.botsPermissionDefaultMigrated = true
    scheduleSave(scheduling, BOT_SAVE_DOMAINS)
  }

  removeBot(bot: Pick<Bot, 'id' | 'hostId'>): boolean {
    const { scheduling } = this[botPersistenceContext]
    const bots = this.getBots()
    const remaining = bots.filter((entry) => entry.id !== bot.id || entry.hostId !== bot.hostId)
    if (remaining.length === bots.length) {
      return false
    }
    revokeAgentSessionPublicationFences([JSON.stringify(['bot', bot.id])])
    const { state } = this[botPersistenceContext].runtime
    if (Array.isArray(state.botsUnreadable)) {
      // A later build that can read the rejected copy must not resurrect a deleted bot.
      const kept = state.botsUnreadable.filter(
        (raw) => !(isRecord(raw) && raw.id === bot.id && raw.hostId === bot.hostId)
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
    scheduleSave(scheduling, BOT_SAVE_DOMAINS)
    return true
  }
}

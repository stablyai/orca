// A bot's chats-tree base rebuilt with its Dispatch history walked on the orchestration reader thread,
// never on main's: one walk in flight per bot that its concurrent reads share, the Dispatches changed
// while it ran re-applied by id before it is kept, and a failed walk backed off with the last base kept.
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  orchestrationReader,
  type OrchestrationReaderClient
} from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import type { BotDispatchPlacement, DispatchLinkLevels } from './bot-chat-dispatches'
import { botChatInputsKey, type BotChatBaseBuild, type BotChatInputs } from './bot-chat-tree-base'
import { indexBotChatTreeCreators, type BotChatTreeEntry } from './bot-chat-tree-entry'

/** What walks a Dispatch history: the reader thread, or in place for a database with no file (tests). */
export type DispatchWalkReader = Pick<OrchestrationReaderClient, 'read'>

/** The history from a placement's chats, walked level by level in one snapshot off this thread. */
export function readDispatchLinkLevels(
  reader: DispatchWalkReader,
  db: OrchestrationDb,
  placement: BotDispatchPlacement
): Promise<DispatchLinkLevels> {
  return reader.read(db, 'dispatchLinkWalk', { creators: placement.creators() })
}

/** A base built whole, its Dispatches placed from a walk off this thread; for a host with no index. */
export async function walkedBotChatBase(
  build: BotChatBaseBuild,
  db: OrchestrationDb,
  reader: DispatchWalkReader = orchestrationReader()
): Promise<BotChatBaseBuild> {
  build.placement.placeLevels(await readDispatchLinkLevels(reader, db, build.placement))
  return build
}

/** After a walk fails, its bot's last base stands this long before one is tried again, doubling. */
const WALK_RETRY_MIN_MS = 1000
const WALK_RETRY_MAX_MS = 60_000
/** A walk invalidated while it ran is walked again at most this many times before it is kept as is. */
const INVALIDATED_REWALKS = 2

type PendingRebuild = {
  db: OrchestrationDb
  /** Not kept until its walk lands; record changes meanwhile mark it as they would a kept one. */
  entry: BotChatTreeEntry
  /** Dispatches changed since the walk was asked for, in the order they changed. */
  changed: Set<string>
  /** Dispatch rows were removed (a reset) meanwhile: the walk may hold them, so it is walked again. */
  removed: boolean
  promise: Promise<BotChatTreeEntry>
  /** The one rebuild queued behind it, shared by every read that needs newer inputs. */
  queued: Promise<BotChatTreeEntry> | null
  /** The newest inputs asked for since a rebuild was queued; null once a reset walked the bot's
   *  current inputs instead. The queued rebuild builds from them unless the kept base already has. */
  queuedInputs: BotChatInputs | null
  /** How many times this walk follows ones invalidated while they ran. */
  attempt: number
}

export type BotChatTreeRebuildDeps = {
  bots: () => readonly Bot[]
  db: () => OrchestrationDb
  inputs: (bot: Bot) => BotChatInputs
  records: () => AgentSessionRecordReader | null
  now?: () => number
  /** The process's orchestration reader by default. */
  walkReader?: () => DispatchWalkReader
  /** A new entry from the bot's home records; its placement holds nothing until its walk lands. */
  build: (
    bot: Bot,
    inputs: BotChatInputs,
    reader: AgentSessionRecordReader | null
  ) => BotChatTreeEntry
  /** Each bot's kept entry; a walked entry becomes the bot's here. */
  kept: Map<string, BotChatTreeEntry>
  /** A bot whose entry is kept now, for its full checks. */
  track: (botId: string) => void
  /** Follows the record store as it is now; true when it was opened anew since last followed. */
  reopened?: () => boolean
}

export class BotChatTreeRebuilds {
  private readonly pending = new Map<string, PendingRebuild>()
  private readonly failures = new Map<string, { retryAt: number; backoffMs: number }>()
  private disposed = false

  constructor(private readonly deps: BotChatTreeRebuildDeps) {}

  /** The bot rebuilt. A walk that fails or is backing off falls back on the kept base (which stays marked
   *  to rebuild), never on a walk on this thread; with no kept base, the read fails. */
  async read(
    bot: Bot,
    inputs: BotChatInputs,
    reader: AgentSessionRecordReader | null
  ): Promise<BotChatBaseBuild> {
    try {
      if (this.disposed) {
        throw new Error('the chat-tree index is disposed')
      }
      if (!this.pending.has(bot.id)) {
        this.assertNotBackingOff(bot.id)
      }
      return (await this.rebuild(bot, inputs, reader)).build
    } catch (error) {
      const last = this.disposed ? undefined : this.deps.kept.get(bot.id)
      if (last) {
        last.full = true
        return last.build
      }
      throw error
    }
  }

  /** A placement's history walked off this thread. */
  walk(db: OrchestrationDb, placement: BotDispatchPlacement): Promise<DispatchLinkLevels> {
    return readDispatchLinkLevels(this.deps.walkReader?.() ?? orchestrationReader(), db, placement)
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  /** The entries still waiting on their walks, by bot. */
  entries(): Map<string, BotChatTreeEntry> {
    return new Map([...this.pending].map(([botId, rebuild]) => [botId, rebuild.entry]))
  }

  /** Dispatches about to be applied to the kept bases: each walk in flight re-applies them when it lands. */
  taken(dispatchIds: readonly string[]): void {
    for (const rebuild of this.pending.values()) {
      dispatchIds.forEach((id) => rebuild.changed.add(id))
    }
  }

  removed(): void {
    for (const rebuild of this.pending.values()) {
      rebuild.removed = true
    }
  }

  /** Late walks are no-ops from here: nothing is kept. */
  dispose(): void {
    this.disposed = true
    this.pending.clear()
    this.failures.clear()
  }

  /** A walk failed lately: none is asked for until its backoff passes. */
  private assertNotBackingOff(botId: string): void {
    const failure = this.failures.get(botId)
    if (failure && this.now() < failure.retryAt) {
      throw new Error(`the Dispatches of ${botId} could not be walked; retrying later`)
    }
  }

  /** The bot's walk in flight, else a new one; a read needing newer inputs queues one more behind it. */
  private rebuild(
    bot: Bot,
    inputs: BotChatInputs,
    reader: AgentSessionRecordReader | null,
    attempt = 0
  ): Promise<BotChatTreeEntry> {
    const running = this.pending.get(bot.id)
    if (!running) {
      return this.start(bot, inputs, reader, attempt)
    }
    const ahead = running.removed || running.entry.build.inputsKey === botChatInputsKey(inputs)
    if (ahead && !running.queued) {
      return running.promise
    }
    // The newest ask wins, even one the walk ahead already answers (A, then B, then A again).
    running.queuedInputs = inputs
    running.queued ??= running.promise.then(
      () => this.runQueued(bot.id, running, false),
      // Behind a walk that failed, the queued one waits out the backoff.
      () => this.runQueued(bot.id, running, true)
    )
    return ahead ? running.promise : running.queued
  }

  private liveBot(botId: string): Bot {
    const bot = this.disposed ? undefined : this.deps.bots().find((entry) => entry.id === botId)
    if (!bot) {
      this.failures.delete(botId)
      throw new Error(`the chats of ${botId} are no longer kept`)
    }
    return bot
  }

  /** A fresh rebuild of the bot from its inputs as they are now. */
  private async again(botId: string, attempt = 0): Promise<BotChatTreeEntry> {
    const bot = this.liveBot(botId)
    return this.rebuild(bot, this.deps.inputs(bot), this.deps.records(), attempt)
  }

  /** The rebuild queued behind `ahead`, for the newest inputs asked for. */
  private async runQueued(
    botId: string,
    ahead: PendingRebuild,
    afterFailure: boolean
  ): Promise<BotChatTreeEntry> {
    const bot = this.liveBot(botId)
    if (afterFailure) {
      this.assertNotBackingOff(botId)
    }
    const inputs = ahead.queuedInputs ?? this.deps.inputs(bot)
    // The kept base was already built from them (the walk ahead was asked for again, or a reset walked
    // the bot's current inputs): no second walk, and no older ask replacing a newer base.
    const kept = this.deps.kept.get(botId)
    if (kept && !kept.full && kept.build.inputsKey === botChatInputsKey(inputs)) {
      return kept
    }
    return this.rebuild(bot, inputs, this.deps.records())
  }

  private start(
    bot: Bot,
    inputs: BotChatInputs,
    reader: AgentSessionRecordReader | null,
    attempt: number
  ): Promise<BotChatTreeEntry> {
    const db = this.deps.db()
    const entry = this.deps.build(bot, inputs, reader)
    let walk: Promise<DispatchLinkLevels>
    try {
      // Asked now: the reader's snapshot holds every commit before this line, and later ones land in
      // `changed` (no orchestration write transaction spans an await, so none is half-done here).
      walk = this.walk(db, entry.build.placement)
    } catch (error) {
      walk = Promise.reject(error)
    }
    const rebuild: PendingRebuild = {
      db,
      entry,
      changed: new Set(),
      removed: false,
      queued: null,
      queuedInputs: null,
      attempt,
      promise: walk.then(
        (levels) => this.landed(bot.id, rebuild, levels),
        (error: unknown) => this.failed(bot.id, rebuild, error)
      )
    }
    this.pending.set(bot.id, rebuild)
    return rebuild.promise
  }

  private landed(
    botId: string,
    rebuild: PendingRebuild,
    levels: DispatchLinkLevels
  ): BotChatTreeEntry | Promise<BotChatTreeEntry> {
    this.settle(botId, rebuild)
    const { entry, db } = rebuild
    entry.build.placement.placeLevels(levels)
    // Disposed, or the bot removed meanwhile: its waiting read gets it, and nothing is kept.
    if (this.disposed || !this.deps.bots().some((bot) => bot.id === botId)) {
      this.failures.delete(botId)
      return entry
    }
    // Walk again from the records and inputs as they are now when a reset removed rows the walk may
    // hold, the database swapped, the record store reopened (asked here, before keeping, not left to the
    // next read), or the base was invalidated meanwhile (a chat joined or left the home): its readers
    // must not get a base that already misses that.
    const reopened = this.deps.reopened?.() ?? false
    const invalidated = entry.full && rebuild.attempt < INVALIDATED_REWALKS
    if (rebuild.removed || this.deps.db() !== db || reopened || invalidated) {
      // That walk takes the bot's current inputs, newer than any ask queued behind this one.
      rebuild.queuedInputs = null
      return this.again(botId, invalidated ? rebuild.attempt + 1 : 0)
    }
    // The changes the walk's snapshot may have missed, by id and in the order they changed.
    if (rebuild.changed.size > 0) {
      const ids = [...rebuild.changed]
      try {
        const byId = new Map(db.listDispatchLinksByIds(ids).map((link) => [link.id, link]))
        ids.forEach((id) => {
          const link = byId.get(id)
          if (link) {
            entry.build.placement.apply(db, link)
          }
        })
      } catch (error) {
        console.warn('[bots] could not re-read Dispatches changed during a walk', error)
        entry.full = true
      }
    }
    indexBotChatTreeCreators(entry)
    this.failures.delete(botId)
    this.deps.kept.set(botId, entry)
    this.deps.track(botId)
    return entry
  }

  private failed(botId: string, rebuild: PendingRebuild, error: unknown): never {
    this.settle(botId, rebuild)
    if (!this.disposed) {
      const backoffMs = Math.min(
        (this.failures.get(botId)?.backoffMs ?? WALK_RETRY_MIN_MS / 2) * 2,
        WALK_RETRY_MAX_MS
      )
      this.failures.set(botId, { retryAt: this.now() + backoffMs, backoffMs })
      // Bots removed since their walks failed are forgotten here, the only place entries are added.
      const present = new Set(this.deps.bots().map((bot) => bot.id))
      for (const id of this.failures.keys()) {
        if (!present.has(id)) {
          this.failures.delete(id)
        }
      }
      // One line per failed walk, spaced by the backoff, and no notice: one would send every window to
      // read again, into the same failure.
      console.warn(
        `[bots] could not walk the Dispatches of ${botId}; next try in ${backoffMs}ms`,
        error
      )
    }
    throw error
  }

  private settle(botId: string, rebuild: PendingRebuild): void {
    if (this.pending.get(botId) === rebuild) {
      this.pending.delete(botId)
    }
  }
}

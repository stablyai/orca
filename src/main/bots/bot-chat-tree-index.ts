// Each bot's chats-tree base, kept between reads and changed in place from the record store's commits
// and the orchestration database's Dispatch changes, so a read costs that bot's chats, not every record
// on the host. It also names the bot each change concerns, for per-bot `botsChanged` notices.
// A rebuild walks the bot's Dispatch history on the orchestration reader thread (bot-chat-tree-rebuilds).
import { structuredAgentSessionIdOfTab } from '../../shared/agent-session/view/structured-agent-session-tab'
import type { Bot } from '../../shared/bot-types'
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { DispatchRowChange } from '../runtime/orchestration/db/worker-status-notice'
import type { BotBackgroundRuns } from './bot-background-run-records'
import {
  botChatInputsKey,
  buildBotChatBase,
  comparableBotChatBase,
  type BotChatBaseBuild,
  type BotChatInputs
} from './bot-chat-tree-base'
import { BotChatTreeRebuilds, type DispatchWalkReader } from './bot-chat-tree-rebuilds'
import { BotChatTreeFullChecks } from './bot-chat-tree-full-checks'
import {
  botChatTreeRecordsTouched,
  botChatTreeStampsMissed,
  buildBotChatTreeEntry,
  indexBotChatTreeCreators,
  refreshBotChatTreeSessions,
  type BotChatTreeEntry
} from './bot-chat-tree-entry'
import { BotHomeRecords, type RecordWorkspaceChange } from './bot-home-records'
import { BotDispatchChanges } from './bot-dispatch-changes'

export type BotChatTreeIndexDeps = {
  bots: () => readonly Bot[]
  records: () => AgentSessionRecordReader | null
  db: () => OrchestrationDb
  backgroundRuns: BotBackgroundRuns
  inputs: (bot: Bot) => BotChatInputs
  /** A change the index tied to bots; the host sends it as a notice. */
  changed: (scope: BotChangeScope) => void
  /** Whether the host is quiet (nothing streaming), so a full check can run. */
  idle?: () => boolean
  now?: () => number
  /** Walks a bot's Dispatch history off this thread; the process's orchestration reader by default. */
  walkReader?: () => DispatchWalkReader
}

export class BotChatTreeIndex {
  private readonly entries = new Map<string, BotChatTreeEntry>()
  // A store read whole again (opened anew, or a missed commit): every base rebuilds.
  private readonly records = new BotHomeRecords(
    (changes, tabsChanged) => this.recordsChanged(changes, tabsChanged),
    () => this.swapped()
  )
  private readonly fullChecks: BotChatTreeFullChecks
  private db: OrchestrationDb | null = null
  private readonly rebuilds: BotChatTreeRebuilds
  private disposed = false
  private readonly dispatchChanges = new BotDispatchChanges({
    db: () => this.deps.db(),
    placements: () =>
      [...this.entries].map(([botId, entry]) => [botId, entry.build.placement] as const),
    taken: (dispatchIds) => this.rebuilds.taken(dispatchIds),
    applied: (botIds, unplaced) => this.dispatchesApplied(botIds, unplaced),
    removed: () => this.dispatchesRemoved(),
    unreadable: () => this.dispatchesRemoved()
  })
  /** Drift found by a check: a missed commit or Dispatch change. Read by tests and the bench. */
  readonly drift = { count: 0, fullChecks: 0, fullCheckMs: 0, cheapCheckMs: 0 }

  constructor(private readonly deps: BotChatTreeIndexDeps) {
    this.fullChecks = new BotChatTreeFullChecks({
      ...(deps.idle ? { idle: deps.idle } : {}),
      now: () => deps.now?.() ?? Date.now(),
      verify: async (botId) => (await this.verify(botId)).ms
    })
    this.rebuilds = new BotChatTreeRebuilds({
      ...deps,
      build: (bot, inputs, reader) =>
        buildBotChatTreeEntry(this.context(), bot, inputs, reader, this.records),
      kept: this.entries,
      reopened: () => this.records.follow(this.deps.records()) === 'seeded',
      track: (botId) => this.fullChecks.track(botId)
    })
  }

  private tell(scope: BotChangeScope): void {
    this.fullChecks.noteChange()
    this.deps.changed(scope)
  }

  /** The bot's base, brought up to date; built from its home's records only. */
  async base(bot: Bot, inputs = this.deps.inputs(bot)): Promise<BotChatBaseBuild> {
    // Disposed: no kept base, and the read refuses before any walk starts.
    const kept = !this.disposed && this.keptBase(bot, inputs, this.deps.records())
    if (kept) {
      return kept
    }
    const rebuilt = await this.rebuilds.read(bot, inputs, this.deps.records())
    // Record changes heard while the walk ran are taken in place; one that moved chats waits a read.
    return (!this.disposed && this.keptBase(bot, inputs, this.deps.records())) || rebuilt
  }

  /** The kept base, records it heard of taken in place; null when it must rebuild (and is marked to). */
  private keptBase(
    bot: Bot,
    inputs: BotChatInputs,
    reader: AgentSessionRecordReader | null
  ): BotChatBaseBuild | null {
    if (this.records.follow(reader) === 'unfollowable') {
      // No commit is ever heard from such a reader: each read builds from it whole, as before the index.
      this.markAllFull()
    }
    this.syncDb()
    this.prune()
    const entry = this.entries.get(bot.id)
    if (!entry || entry.full || entry.build.inputsKey !== botChatInputsKey(inputs)) {
      return null
    }
    const started = performance.now()
    const missed = reader ? this.cheapCheck(entry, reader) : null
    this.drift.cheapCheckMs += performance.now() - started
    if (missed) {
      this.noteDrift(bot.id, missed)
    }
    if (
      missed ||
      (reader &&
        entry.dirtySessions.size > 0 &&
        !refreshBotChatTreeSessions(this.context(), bot, entry, reader, this.records))
    ) {
      entry.full = true
      return null
    }
    return entry.build
  }

  /** What a base is built from. A database swapped since last seen is taken first (every base rebuilds,
   *  every bot is due a full check), so a base built for the new one is never marked for the old. */
  private context() {
    return { db: this.syncDb(), backgroundRuns: this.deps.backgroundRuns }
  }

  private syncDb(): OrchestrationDb {
    const db = this.deps.db()
    if (this.db !== db) {
      this.swapped()
      this.db = db
    }
    return db
  }

  /** O(the bot's chats): no commit went unheard by the store's own counts, and each home record is the
   *  row the index last read. Returns what it missed, if anything. */
  private cheapCheck(entry: BotChatTreeEntry, reader: AgentSessionRecordReader): string | null {
    const missed = this.records.missed(reader)
    if (missed) {
      this.records.seed(reader)
      return missed
    }
    return botChatTreeStampsMissed(entry, reader, this.records) ? 'record' : null
  }

  private prune(): void {
    const ids = new Set(this.deps.bots().map((bot) => bot.id))
    for (const id of this.entries.keys()) {
      if (!ids.has(id)) {
        this.entries.delete(id)
        this.fullChecks.forget(id)
      }
    }
  }

  /** A store opened again or a database swapped: every base rebuilds, and every bot is due a full check. */
  private swapped(): void {
    this.markAllFull()
    this.fullChecks.dueAll()
  }

  /** Every kept base rebuilds; so does one still being walked, once it lands. */
  private markAllFull(): void {
    for (const entry of [...this.entries.values(), ...this.rebuilds.entries().values()]) {
      entry.full = true
    }
  }

  private noteDrift(botId: string, what: string): void {
    this.drift.count += 1
    console.warn(`[bots] chat-tree index drift for ${botId}: ${what}; rebuilt`)
  }

  private botOfHomeMap(): Map<string, string> {
    return new Map(
      this.deps.bots().map((bot) => [folderWorkspaceKey(bot.folderWorkspaceId), bot.id])
    )
  }

  /** The store committed these records: each bot whose home they were or are in hears of it. */
  private recordsChanged(changes: readonly RecordWorkspaceChange[], tabsChanged: boolean): void {
    const touched = botChatTreeRecordsTouched(changes, tabsChanged, {
      kept: this.entries,
      walking: this.rebuilds.entries(),
      botOfHome: this.botOfHomeMap(),
      reader: this.deps.records(),
      home: this.records
    })
    if (touched.size > 0) {
      this.tell({ botIds: [...touched], kinds: ['chats'] })
    }
  }

  /** A Dispatch row changed (any writer, through the database's own trigger): told to the bots whose
   *  chats or workers it belongs to once the write's transaction ends. */
  dispatchLinkChanged(dispatchId: string | null, change: DispatchRowChange = 'written'): void {
    this.dispatchChanges.changed(dispatchId, change)
  }

  /** Dispatches were deleted (an orchestration reset): every base rebuilds, and every bot hears. */
  private dispatchesRemoved(): void {
    this.rebuilds.removed()
    this.markAllFull()
    this.tell({ kinds: ['workers'] })
  }

  private dispatchesApplied(botIds: ReadonlySet<string>, unplaced: readonly string[]): void {
    for (const botId of botIds) {
      const entry = this.entries.get(botId)
      if (entry) {
        indexBotChatTreeCreators(entry)
      }
    }
    // A Dispatch no kept bot places may be a never-read bot's.
    const owners = unplaced.length > 0 ? this.ownersOf(unplaced, true) : []
    if (owners === null) {
      this.tell({ kinds: ['workers'] })
    } else if (botIds.size > 0 || owners.length > 0) {
      this.tell({ botIds: [...new Set([...botIds, ...owners])], kinds: ['workers'] })
    }
  }

  /** The bot whose chat, worker or run this session is; null for none the index knows. */
  botOfSession(sessionId: string): string | null {
    const workspace =
      this.records.workspaceOfSession(sessionId) ??
      this.deps.records()?.getRecord(sessionId)?.location.workspaceId
    const home = workspace ? this.botOfHomeMap().get(workspace) : undefined
    return home ?? this.find((entry) => entry.creatorSessions.has(sessionId))
  }

  /** The bot a pane works for: its chat's, or one of its workers' or runs' panes. */
  botOfPane(paneKey: string): string | null {
    const tabId = parsePaneKey(paneKey)?.tabId
    const sessionId = tabId ? structuredAgentSessionIdOfTab(tabId) : null
    return (
      (sessionId ? this.botOfSession(sessionId) : null) ??
      this.find((entry) => entry.creatorPanes.has(paneKey))
    )
  }

  /** The bots these Dispatches are workers of; null when a bot's chats can't be read. */
  ownersOf(dispatchIds: readonly string[], unreadOnly = false): string[] | null {
    const among = this.deps.bots().filter((bot) => !unreadOnly || !this.entries.has(bot.id))
    const placed = ({ id }: Bot) =>
      dispatchIds.some((d) => this.entries.get(id)?.build.placement.has(d))
    return this.readEveryBot() ? among.filter(placed).map(({ id }) => id) : null
  }

  botOfDispatch(dispatchId: string): string | null {
    return this.find((entry) => entry.build.placement.has(dispatchId))
  }

  botOfWorktree(worktreeId: string): string | null {
    return this.find((entry) => entry.worktrees.has(worktreeId))
  }

  private find(test: (entry: BotChatTreeEntry) => boolean): string | null {
    for (const [botId, entry] of this.entries) {
      if (test(entry)) {
        return botId
      }
    }
    return null
  }

  /** Whether every bot's base is kept. A never-read bot's is read in the background (its walk runs off
   *  this thread), so until it lands this is false and the caller tells every bot, as when one can't be
   *  read; false too before the record store opens (a base would read no chats and hide every owner). */
  readEveryBot(): boolean {
    const unread = this.deps.records()
      ? this.deps.bots().filter((bot) => !this.entries.has(bot.id))
      : null
    // A failed walk is logged where it fails, once per backoff step.
    unread?.forEach((bot) => void this.base(bot).catch(() => {}))
    return unread?.length === 0
  }

  /** Look around or Tidy-up marked a run: which chats are runs, not chats, may have changed. */
  lookAroundChanged(): void {
    this.markAllFull()
  }

  /** The bot's base against one built from every record on the host. Drift replaces the base. Both
   *  walks run off this thread, and `ms` is this thread's time only; a kept base that took a change
   *  while the full walk ran may differ from it for that alone, so such a check gives no verdict. */
  async verify(botId: string): Promise<{ drift: boolean; ms: number }> {
    const bot = this.deps.bots().find((entry) => entry.id === botId)
    if (!bot) {
      return { drift: false, ms: 0 }
    }
    const inputs = this.deps.inputs(bot)
    const kept = await this.base(bot, inputs)
    // The whole-host build waits for a quiet host: the await may have outlasted the quiet it began in.
    if (this.disposed || this.deps.idle?.() === false) {
      return { drift: false, ms: 0 }
    }
    let started = performance.now()
    const before = comparableBotChatBase(kept)
    const db = this.deps.db()
    const reader = this.deps.records()
    const full = buildBotChatBase(this.context(), reader, inputs, reader?.listRecords() ?? [])
    const walk = this.rebuilds.walk(db, full.placement)
    let ms = performance.now() - started
    const levels = await walk
    started = performance.now()
    const entry = this.entries.get(botId)
    const after = comparableBotChatBase(kept)
    if (this.disposed || after !== before || entry?.build !== kept || this.deps.db() !== db) {
      return { drift: false, ms: ms + performance.now() - started }
    }
    full.placement.placeLevels(levels)
    const drift = after !== comparableBotChatBase(full)
    if (drift && entry) {
      this.noteDrift(botId, 'full check')
      entry.full = true
      // No read is waiting on a full check: the bot's readers must hear to see the corrected base.
      this.tell({ botIds: [botId], kinds: ['chats', 'workers'] })
    }
    ms += performance.now() - started
    this.drift.fullChecks += 1
    this.drift.fullCheckMs += ms
    return { drift, ms }
  }

  dispose(): void {
    this.disposed = true
    this.rebuilds.dispose()
    this.records.stop()
    this.fullChecks.dispose()
    this.entries.clear()
  }
}

export function createBotChatTreeIndex(deps: BotChatTreeIndexDeps): BotChatTreeIndex {
  return new BotChatTreeIndex(deps)
}

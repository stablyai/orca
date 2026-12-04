import type { BotNeedsYouCounts } from '../../shared/bots/bot-change-scope'
import type { Bot } from '../../shared/bot-types'
import { botItemStaleDays } from '../../shared/bots/bot-item-groups'
import type SyncDatabase from '../sqlite/sync-database'
import type { BotItemsRemote } from './bot-items-ops'
import { optionalInteger } from './bot-items-rows'

type BotCount = {
  at: number
  visible: number
  othersLast: number
  refreshAt: number
  ageDays: number | null
}

const DAY_MS = 86_400_000

export function readBotNeedsYouCounts(
  store: BotItemsRemote | null,
  bots: readonly Bot[],
  now: number,
  legacy: boolean
): BotNeedsYouCounts | Promise<BotNeedsYouCounts> {
  if (!store) {
    return { counts: {}, othersLast: {}, at: now }
  }
  const legacyDays = legacy
    ? Object.fromEntries(bots.map((bot) => [bot.id, botItemStaleDays(bot.itemsStale)]))
    : undefined
  return store.needsYou(
    bots.map(({ id }) => id),
    now,
    legacyDays
  )
}

export class BotItemNeedsYouCounts {
  private readonly counts = new Map<string, BotCount>()
  private readonly legacyCounts = new Map<string, BotCount>()
  private dataVersion: number | undefined

  constructor(private readonly db: SyncDatabase) {}

  read(
    botIds: readonly string[],
    now: number,
    legacyDays?: Readonly<Record<string, number | null>>
  ): BotNeedsYouCounts {
    const version = Number(this.db.pragma('main.data_version', { simple: true }))
    if (this.dataVersion === undefined) {
      this.watchWrites()
    } else if (this.dataVersion !== version) {
      this.counts.clear()
      this.legacyCounts.clear()
    }
    this.dataVersion = version

    const currentBots = new Set(botIds)
    for (const lookup of [this.counts, this.legacyCounts]) {
      for (const botId of lookup.keys()) {
        if (!currentBots.has(botId)) {
          lookup.delete(botId)
        }
      }
    }

    const counts: Record<string, number> = {}
    const othersLast: Record<string, number> = {}
    let nextRefresh = Infinity
    for (const botId of currentBots) {
      const days = legacyDays?.[botId] ?? null
      const lookup = days === null ? this.counts : this.legacyCounts
      let count = lookup.get(botId)
      if (!count || count.ageDays !== days || now < count.at || now >= count.refreshAt) {
        count = this.countBot(botId, now, days)
        lookup.set(botId, count)
      }
      if (count.visible > 0) {
        counts[botId] = count.visible
        othersLast[botId] = count.othersLast
      }
      nextRefresh = Math.min(nextRefresh, count.refreshAt)
    }
    return {
      counts,
      othersLast,
      at: now,
      ...(nextRefresh < Infinity ? { staleInMs: nextRefresh - now } : {})
    }
  }

  private countBot(botId: string, now: number, ageDays: number | null): BotCount {
    const ageMs = ageDays === null ? null : ageDays * DAY_MS
    const visible =
      ageMs === null
        ? this.db
            .prepare(
              `SELECT COUNT(*) AS count, MAX(others_last_event_id) AS others_last FROM items
       WHERE status = 'needs_you' AND owner_bot_id = ?
         AND (snoozed_until IS NULL OR snoozed_until <= ?)`
            )
            .get(botId, now)
        : this.countLegacyVisible(botId, now, now - ageMs)
    const wake = this.db
      .prepare(
        `SELECT MIN(snoozed_until) AS at FROM items
       WHERE status = 'needs_you' AND owner_bot_id = ? AND snoozed_until > ?`
      )
      .get(botId, now)
    const oldest = visible && optionalInteger(visible, 'oldest')
    return {
      at: now,
      visible: Number(visible?.count ?? 0),
      othersLast: Number(visible?.others_last ?? 0),
      ageDays,
      refreshAt: Math.min(
        (wake && optionalInteger(wake, 'at')) ?? Infinity,
        oldest == null || ageMs === null ? Infinity : oldest + ageMs
      )
    }
  }

  /** Older clients still group Needs you by age. The two ranges include recently expired snoozes. */
  private countLegacyVisible(botId: string, now: number, cutoff: number) {
    return this.db
      .prepare(
        `SELECT COUNT(*) AS count, MAX(others_last_event_id) AS others_last, MIN(activity_at) AS oldest FROM (
         SELECT others_last_event_id, MAX(last_activity_at, COALESCE(snoozed_until, last_activity_at)) AS activity_at
         FROM items WHERE status = 'needs_you' AND owner_bot_id = ? AND last_activity_at > ?
           AND (snoozed_until IS NULL OR snoozed_until <= ?)
         UNION ALL
         SELECT others_last_event_id, snoozed_until AS activity_at
         FROM items WHERE status = 'needs_you' AND owner_bot_id = ? AND snoozed_until > ?
           AND snoozed_until <= ? AND last_activity_at <= ?
       )`
      )
      .get(botId, cutoff, now, botId, cutoff, now, cutoff)
  }

  private watchWrites(): void {
    // This connection invalidates only affected owners. data_version covers other connections.
    this.db.function('invalidate_bot_needs_you', (botId) => {
      if (typeof botId === 'string') {
        this.counts.delete(botId)
        this.legacyCounts.delete(botId)
      }
      return null
    })
    this.db.exec(`
      CREATE TEMP TRIGGER IF NOT EXISTS bot_needs_you_insert AFTER INSERT ON main.items
      WHEN NEW.status = 'needs_you'
      BEGIN SELECT invalidate_bot_needs_you(NEW.owner_bot_id); END;

      CREATE TEMP TRIGGER IF NOT EXISTS bot_needs_you_delete AFTER DELETE ON main.items
      WHEN OLD.status = 'needs_you'
      BEGIN SELECT invalidate_bot_needs_you(OLD.owner_bot_id); END;

      CREATE TEMP TRIGGER IF NOT EXISTS bot_needs_you_update
      AFTER UPDATE OF status, owner_bot_id, snoozed_until, others_last_event_id ON main.items
      WHEN (OLD.status = 'needs_you' OR NEW.status = 'needs_you') AND (
        OLD.status IS NOT NEW.status OR OLD.owner_bot_id IS NOT NEW.owner_bot_id OR
        OLD.snoozed_until IS NOT NEW.snoozed_until OR OLD.others_last_event_id IS NOT NEW.others_last_event_id
      )
      BEGIN
        SELECT invalidate_bot_needs_you(OLD.owner_bot_id) WHERE OLD.status = 'needs_you';
        SELECT invalidate_bot_needs_you(NEW.owner_bot_id)
          WHERE NEW.status = 'needs_you' AND (OLD.status != 'needs_you' OR OLD.owner_bot_id IS NOT NEW.owner_bot_id);
      END;
    `)
  }
}

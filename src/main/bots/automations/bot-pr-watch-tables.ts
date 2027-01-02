// Row-updated SQLite storage for persistent bot PR watches in bot-items.sqlite.
import type SyncDatabase from '../../sqlite/sync-database'
import { isOpenBotItemStatus } from '#shared/bots/items/bot-items'
import { statusOf } from '../items/bot-items-rows'
import {
  isSafetyPause,
  isWatchActive,
  isWatchTerminal,
  normalizePrWatchSubject,
  type BotPrWatchPatch,
  type BotPrWatchRecord
} from './bot-pr-watch-triggers'

/** Additive migration (raisesWriteFloor: false): older builds ignore this table and keep writing. */
export const BOT_PR_WATCH_MIGRATION_SQL = `
  CREATE TABLE IF NOT EXISTS bot_pr_watches (bot_id TEXT NOT NULL, pr_subject TEXT NOT NULL, item_uid TEXT NOT NULL, paused_reason TEXT, updated_at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (bot_id, pr_subject));
  CREATE INDEX IF NOT EXISTS idx_bot_pr_watches_pr ON bot_pr_watches(pr_subject);
  CREATE INDEX IF NOT EXISTS idx_bot_pr_watches_item ON bot_pr_watches(item_uid);
  CREATE INDEX IF NOT EXISTS idx_bot_pr_watches_open ON bot_pr_watches(bot_id) WHERE paused_reason IS NULL OR paused_reason NOT IN ('merged', 'closed');
  CREATE INDEX IF NOT EXISTS idx_bot_pr_watches_active_updated ON bot_pr_watches(updated_at DESC) WHERE paused_reason IS NULL;
  CREATE INDEX IF NOT EXISTS idx_bot_pr_watches_active_bot ON bot_pr_watches(bot_id, updated_at DESC) WHERE paused_reason IS NULL;
`

type BotPrWatchOpenCandidate = Pick<
  BotPrWatchRecord,
  'botId' | 'prSubject' | 'itemUid' | 'chatId'
> & { lastEventId: number }
export type BotPrWatchArmInput = BotPrWatchOpenCandidate & {
  headSha?: string | null
  draft?: boolean | null
  now: number
}
export type BotPrWatchSyncScope = { itemUid: string } | { botId: string | null }
type BotPrWatchSyncResult = {
  subscriptionChanged: boolean
  candidates: BotPrWatchOpenCandidate[]
  updatedWatches?: BotPrWatchRecord[]
  activeWatches?: BotPrWatchRecord[]
}

const UPSERT = `INSERT INTO bot_pr_watches (bot_id, pr_subject, item_uid, paused_reason, updated_at, data) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(bot_id, pr_subject) DO UPDATE SET item_uid = excluded.item_uid, paused_reason = excluded.paused_reason, updated_at = excluded.updated_at, data = excluded.data`
const SIBLING_SQL = `SELECT i.uid, i.chat_id, i.last_event_id FROM active_item_links l JOIN items i ON i.uid = l.item_uid
  WHERE l.kind = 'pr' AND l.ref = ? COLLATE NOCASE AND i.owner_bot_id = ? AND i.assignee_kind IS NULL AND i.uid != ? AND i.status NOT IN ('done', 'canceled') ORDER BY i.last_activity_at DESC, i.last_event_id DESC LIMIT 1`
const OWNER_AGG_SQL = `SELECT MAX(id) AS max_id, MAX(CASE WHEN json_extract(actor, '$.kind') = 'owner' THEN id ELSE 0 END) AS owner_id,
  MAX(CASE WHEN json_extract(actor, '$.kind') = 'owner' THEN created_at ELSE 0 END) AS owner_at FROM item_events WHERE item_uid = ? AND id > ?`
const OPEN_LINKS_SQL = (tbl: string, where: string) =>
  `SELECT l.ref, i.uid, i.owner_bot_id, i.chat_id, i.last_event_id FROM ${tbl} l JOIN items i ON i.uid = l.item_uid
   WHERE ${where}l.kind = 'pr' AND i.assignee_kind IS NULL AND i.status NOT IN ('done', 'canceled') ORDER BY i.last_activity_at DESC, i.last_event_id DESC`
const TERMINAL_SQL =
  "SELECT 1 FROM bot_pr_watches WHERE pr_subject = ? AND paused_reason IN ('merged', 'closed') LIMIT 1"
const ARM_ITEM_SQL = `SELECT i.chat_id, i.last_event_id FROM items i JOIN active_item_links l ON l.item_uid = i.uid
  WHERE i.uid = ? AND i.owner_bot_id = ? AND i.assignee_kind IS NULL AND i.status NOT IN ('done', 'canceled') AND l.kind = 'pr' AND l.ref = ? COLLATE NOCASE LIMIT 1`
const NON_TERMINAL = "(paused_reason IS NULL OR paused_reason NOT IN ('merged', 'closed'))"
const ZERO = { ciCycles: 0, commentWakes: 0, awaitingPush: false } as const
const norm = (s: string) => normalizePrWatchSubject(s) ?? s.trim().toLowerCase()
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: written solely by BotPrWatchTables.save.
const rowOf = (r: Record<string, unknown>) => JSON.parse(String(r.data)) as BotPrWatchRecord

export class BotPrWatchTables {
  constructor(
    private readonly db: SyncDatabase,
    private readonly readOnly: boolean,
    private readonly tx: <T>(w: () => T) => T
  ) {}

  private all = (sql: string, ...a: (string | number | null)[]) => this.db.prepare(sql).all(...a)
  private one = (sql: string, ...a: (string | number | null)[]) => this.db.prepare(sql).get(...a)
  private get = (b: string, pr: string) => {
    const r = this.one('SELECT data FROM bot_pr_watches WHERE bot_id = ? AND pr_subject = ?', b, pr)
    return r ? rowOf(r) : null
  }
  private hasTerminal = (pr: string) => Boolean(this.one(TERMINAL_SQL, pr))
  private save = (w: BotPrWatchRecord) => (
    this.db
      .prepare(UPSERT)
      .run(w.botId, w.prSubject, w.itemUid, w.pausedReason, w.updatedAt, JSON.stringify(w)),
    w
  )
  private listActive = (botId: string | null) =>
    this.all(
      `SELECT data FROM bot_pr_watches WHERE paused_reason IS NULL${botId ? ' AND bot_id = ?' : ''} ORDER BY updated_at DESC`,
      ...(botId ? [botId] : [])
    ).map(rowOf)

  byPr = (pr: string) =>
    this.all('SELECT data FROM bot_pr_watches WHERE pr_subject = ?', norm(pr)).map(rowOf)

  arm(i: BotPrWatchArmInput): { watch: BotPrWatchRecord | null; subscriptionChanged: boolean } {
    const pr = !this.readOnly ? normalizePrWatchSubject(i.prSubject) : null
    if (!pr) {
      return { watch: null, subscriptionChanged: false }
    }
    return this.tx(() => {
      const cur = this.get(i.botId, pr)
      if ((cur && cur.pausedReason !== 'item_closed') || this.hasTerminal(pr)) {
        return { watch: cur, subscriptionChanged: false }
      }
      const item = this.one(ARM_ITEM_SQL, i.itemUid, i.botId, pr)
      if (!item) {
        return { watch: null, subscriptionChanged: false }
      }
      const ev = Number(item.last_event_id ?? 0)
      const next: BotPrWatchRecord = {
        ...ZERO,
        botId: i.botId,
        prSubject: pr,
        itemUid: i.itemUid,
        chatId: String(item.chat_id),
        pausedReason: null,
        draftCheckedAt: null,
        headSha: i.headSha !== undefined ? i.headSha : (cur?.headSha ?? null),
        draft: i.draft !== undefined ? i.draft : (cur?.draft ?? null),
        ownerEventId: Math.max(cur?.ownerEventId ?? 0, ev),
        scannedEventId: Math.max(cur?.scannedEventId ?? 0, ev),
        humanAt: Math.max(cur?.humanAt ?? 0, i.now),
        lastEventAt: cur?.lastEventAt ?? 0,
        lastKey: cur?.lastKey ?? null,
        createdAt: cur?.createdAt ?? i.now,
        updatedAt: i.now
      }
      return { watch: this.save(next), subscriptionChanged: true }
    })
  }

  update = (botId: string, pr: string, patch: BotPrWatchPatch): BotPrWatchRecord | null => {
    const key = norm(pr),
      entries = Object.entries(patch).filter(([, v]) => v !== undefined)
    if (this.readOnly || entries.length === 0) {
      return this.get(botId, key)
    }
    return this.tx(() => {
      const cur = this.get(botId, key)
      const vals = cur ? new Map(Object.entries(cur)) : null
      return !cur || entries.every(([k, v]) => vals?.get(k) === v)
        ? cur
        : this.save({ ...cur, ...Object.fromEntries(entries) })
    })
  }

  markTerminal = (pr: string, reason: 'merged' | 'closed', key: string | null, now: number) =>
    !this.readOnly &&
    this.tx(() =>
      this.byPr(pr).reduce((had, w) => {
        const lastKey = key ?? w.lastKey
        if (w.pausedReason !== reason || w.awaitingPush || w.lastKey !== lastKey) {
          this.save({ ...w, pausedReason: reason, awaitingPush: false, lastKey, updatedAt: now })
        }
        return had || isWatchActive(w)
      }, false)
    )

  deleteBotRows = (botId: string) =>
    this.db.prepare('DELETE FROM bot_pr_watches WHERE bot_id = ?').run(botId).changes > 0

  forgetBot = (botId: string) => !this.readOnly && this.tx(() => this.deleteBotRows(botId))

  sync(scope: BotPrWatchSyncScope, now: number): BotPrWatchSyncResult {
    const isItem = 'itemUid' in scope
    if (this.readOnly) {
      return {
        subscriptionChanged: false,
        candidates: [],
        ...(isItem ? {} : { activeWatches: this.listActive(scope.botId) })
      }
    }
    return this.tx(() => {
      const arg = isItem ? [scope.itemUid] : scope.botId ? [scope.botId] : []
      const watchSql = isItem
        ? 'SELECT data FROM bot_pr_watches WHERE item_uid = ?'
        : `SELECT data FROM bot_pr_watches WHERE ${NON_TERMINAL}${scope.botId ? ' AND bot_id = ?' : ''}`
      const byItem = new Map<string, BotPrWatchRecord[]>()
      for (const w of this.all(watchSql, ...arg).map(rowOf)) {
        ;(byItem.get(w.itemUid) ?? byItem.set(w.itemUid, []).get(w.itemUid)!).push(w)
      }
      const sibOwners = new Map<string, { ownerId: number; ownerAt: number }>()
      const updated: BotPrWatchRecord[] = []
      for (const [uid, list] of byItem) {
        updated.push(...this.reconcile(uid, list, now, sibOwners))
      }
      const linkSql = OPEN_LINKS_SQL(
        isItem ? 'item_links' : 'active_item_links',
        isItem ? 'l.item_uid = ? AND ' : scope.botId ? 'i.owner_bot_id = ? AND ' : ''
      )
      const seen = new Set<string>(),
        candidates: BotPrWatchOpenCandidate[] = []
      for (const r of this.all(linkSql, ...arg)) {
        const prSubject = normalizePrWatchSubject(String(r.ref)),
          botId = String(r.owner_bot_id),
          k = `${botId}\0${prSubject}`
        if (prSubject && !seen.has(k)) {
          seen.add(k)
          const cur = this.get(botId, prSubject)
          if ((!cur || cur.pausedReason === 'item_closed') && !this.hasTerminal(prSubject)) {
            candidates.push({
              botId,
              itemUid: String(r.uid),
              chatId: String(r.chat_id),
              prSubject,
              lastEventId: Number(r.last_event_id ?? 0)
            })
          }
        }
      }
      return {
        subscriptionChanged: updated.length > 0,
        candidates,
        ...(isItem && updated.length ? { updatedWatches: updated } : {}),
        ...(isItem ? {} : { activeWatches: this.listActive(scope.botId) })
      }
    })
  }

  private reconcile(
    itemUid: string,
    watches: readonly BotPrWatchRecord[],
    now: number,
    sibOwners: Map<string, { ownerId: number; ownerAt: number }>
  ): BotPrWatchRecord[] {
    const live = watches.filter((w) => !isWatchTerminal(w))
    if (live.length === 0) {
      return []
    }
    const item = this.one(
      'SELECT owner_bot_id, assignee_kind, chat_id, status, last_event_id FROM items WHERE uid = ?',
      itemUid
    )
    const openOwner =
      item && item.assignee_kind == null && isOpenBotItemStatus(statusOf(item.status))
        ? String(item.owner_bot_id)
        : null
    const changed: BotPrWatchRecord[] = [],
      openOwned: BotPrWatchRecord[] = []
    for (const w of live) {
      if (openOwner === w.botId) {
        openOwned.push(w)
      } else if (w.pausedReason !== 'item_closed' && w.pausedReason !== 'manual_stop') {
        const sib = this.one(SIBLING_SQL, w.prSubject, w.botId, w.itemUid)
        changed.push(
          ...(sib ? this.moveToSibling(w, sib, now, sibOwners) : this.closeWithItem(w, now))
        )
      }
    }
    return item && openOwned.length > 0
      ? [...changed, ...this.catchUpWithItem(itemUid, item, openOwned, now)]
      : changed
  }

  /** Follows the PR to another open item of the bot; like the next two, returns what subscribers hear of. */
  private moveToSibling(
    w: BotPrWatchRecord,
    sib: Record<string, unknown>,
    now: number,
    sibOwners: Map<string, { ownerId: number; ownerAt: number }>
  ): BotPrWatchRecord[] {
    const sibUid = String(sib.uid),
      ev = Number(sib.last_event_id ?? 0)
    let own = sibOwners.get(sibUid)
    if (!own) {
      const a = this.one(OWNER_AGG_SQL, sibUid, 0)
      own = { ownerId: Number(a?.owner_id ?? 0), ownerAt: Number(a?.owner_at ?? 0) }
      sibOwners.set(sibUid, own)
    }
    const newer = own.ownerAt > w.humanAt,
      resume = newer && isSafetyPause(w.pausedReason)
    const saved = this.save({
      ...w,
      ...(newer ? ZERO : {}),
      itemUid: sibUid,
      chatId: String(sib.chat_id),
      pausedReason: resume ? null : w.pausedReason,
      ownerEventId: Math.max(own.ownerId, ev),
      scannedEventId: ev,
      humanAt: Math.max(w.humanAt, own.ownerAt),
      updatedAt: now
    })
    return resume || isWatchActive(saved) ? [saved] : []
  }

  private closeWithItem(w: BotPrWatchRecord, now: number): BotPrWatchRecord[] {
    const saved = this.save({
      ...w,
      pausedReason: 'item_closed',
      awaitingPush: false,
      updatedAt: now
    })
    return isWatchActive(w) ? [saved] : []
  }

  /** The owner's new activity on the item resumes its watches; any other only moves them along. */
  private catchUpWithItem(
    itemUid: string,
    item: Record<string, unknown>,
    watches: readonly BotPrWatchRecord[],
    now: number
  ): BotPrWatchRecord[] {
    const chatId = String(item.chat_id),
      stale = watches.filter((w) => w.scannedEventId < Number(item.last_event_id ?? 0))
    const a = stale.length
      ? this.one(OWNER_AGG_SQL, itemUid, Math.min(...stale.map((w) => w.scannedEventId)))
      : undefined
    const maxId = Number(a?.max_id ?? 0),
      ownerId = Number(a?.owner_id ?? 0),
      ownerAt = Number(a?.owner_at ?? 0)
    const changed: BotPrWatchRecord[] = []
    for (const w of watches) {
      if (ownerId > w.ownerEventId) {
        const resume = isSafetyPause(w.pausedReason)
        const saved = this.save({
          ...w,
          ...ZERO,
          chatId,
          pausedReason: resume ? null : w.pausedReason,
          ownerEventId: ownerId,
          scannedEventId: Math.max(maxId, w.scannedEventId),
          humanAt: Math.max(w.humanAt, ownerAt || now),
          updatedAt: now
        })
        if (resume || isWatchActive(saved)) {
          changed.push(saved)
        }
      } else if (w.chatId !== chatId || maxId > w.scannedEventId) {
        this.save({ ...w, chatId, scannedEventId: Math.max(maxId, w.scannedEventId) })
      }
    }
    return changed
  }
}

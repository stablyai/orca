// Row-updated SQLite storage for persistent bot PR watches in bot-items.sqlite.
import type SyncDatabase from '../sqlite/sync-database'
import { isOpenBotItemStatus } from '../../shared/bots/bot-items'
import { statusOf } from './bot-items-rows'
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
  CREATE TABLE bot_pr_watches (
    bot_id TEXT NOT NULL, pr_subject TEXT NOT NULL, item_uid TEXT NOT NULL,
    paused_reason TEXT, updated_at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (bot_id, pr_subject)
  );
  CREATE INDEX idx_bot_pr_watches_pr ON bot_pr_watches(pr_subject);
  CREATE INDEX idx_bot_pr_watches_item ON bot_pr_watches(item_uid);
  CREATE INDEX idx_bot_pr_watches_open ON bot_pr_watches(bot_id) WHERE paused_reason IS NULL OR paused_reason NOT IN ('merged', 'closed');
  CREATE INDEX idx_bot_pr_watches_active_updated ON bot_pr_watches(updated_at DESC) WHERE paused_reason IS NULL;
  CREATE INDEX idx_bot_pr_watches_active_bot ON bot_pr_watches(bot_id, updated_at DESC) WHERE paused_reason IS NULL;
`

export type BotPrWatchArmInput = {
  botId: string
  prSubject: string
  itemUid: string
  chatId: string
  headSha?: string | null
  draft?: boolean | null
  lastEventId: number
  now: number
}
export type BotPrWatchOpenCandidate = Pick<
  BotPrWatchArmInput,
  'botId' | 'itemUid' | 'chatId' | 'prSubject' | 'lastEventId'
>
export type BotPrWatchSyncScope = { itemUid: string } | { botId: string | null }
export type BotPrWatchSyncResult = {
  subscriptionChanged: boolean
  candidates: BotPrWatchOpenCandidate[]
  updatedWatches?: BotPrWatchRecord[]
  activeWatches?: BotPrWatchRecord[]
}

const UPSERT = `INSERT INTO bot_pr_watches (bot_id, pr_subject, item_uid, paused_reason, updated_at, data)
  VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(bot_id, pr_subject) DO UPDATE SET
    item_uid = excluded.item_uid, paused_reason = excluded.paused_reason, updated_at = excluded.updated_at, data = excluded.data`
const SIBLING_SQL = `SELECT i.uid, i.chat_id, i.last_event_id FROM active_item_links l JOIN items i ON i.uid = l.item_uid
  WHERE l.kind = 'pr' AND l.ref = ? COLLATE NOCASE AND i.owner_bot_id = ? AND i.uid != ?
    AND i.status NOT IN ('done', 'canceled') ORDER BY i.last_activity_at DESC, i.last_event_id DESC LIMIT 1`
const OWNER_AGG_SQL = `SELECT MAX(id) AS max_id,
  MAX(CASE WHEN json_extract(actor, '$.kind') = 'owner' THEN id ELSE 0 END) AS owner_id,
  MAX(CASE WHEN json_extract(actor, '$.kind') = 'owner' THEN created_at ELSE 0 END) AS owner_at
  FROM item_events WHERE item_uid = ? AND id > ?`
const OPEN_LINKS_SQL = (tbl: string, where: string) =>
  `SELECT l.ref, i.uid, i.owner_bot_id, i.chat_id, i.last_event_id FROM ${tbl} l JOIN items i ON i.uid = l.item_uid
   WHERE ${where}l.kind = 'pr' AND i.status NOT IN ('done', 'canceled') ORDER BY i.last_activity_at DESC, i.last_event_id DESC`
const TERMINAL_SQL =
  "SELECT 1 FROM bot_pr_watches WHERE pr_subject = ? AND paused_reason IN ('merged', 'closed') LIMIT 1"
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
      const next: BotPrWatchRecord = {
        ...ZERO,
        botId: i.botId,
        prSubject: pr,
        itemUid: i.itemUid,
        chatId: i.chatId,
        pausedReason: null,
        draftCheckedAt: null,
        headSha: i.headSha ?? cur?.headSha ?? null,
        draft: i.draft ?? cur?.draft ?? null,
        ownerEventId: Math.max(cur?.ownerEventId ?? 0, i.lastEventId),
        scannedEventId: Math.max(cur?.scannedEventId ?? 0, i.lastEventId),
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
      return !cur || entries.every(([k, v]) => cur[k as keyof BotPrWatchRecord] === v)
        ? cur
        : this.save({ ...cur, ...patch })
    })
  }

  markTerminal = (
    pr: string,
    reason: 'merged' | 'closed',
    key: string | null,
    now: number
  ): boolean =>
    !this.readOnly &&
    this.tx(() =>
      this.byPr(pr).reduce((had, w) => {
        this.save({
          ...w,
          pausedReason: reason,
          awaitingPush: false,
          lastKey: key ?? w.lastKey,
          updatedAt: now
        })
        return had || isWatchActive(w)
      }, false)
    )

  forgetBot = (botId: string): boolean =>
    !this.readOnly &&
    this.tx(
      () => this.db.prepare('DELETE FROM bot_pr_watches WHERE bot_id = ?').run(botId).changes > 0
    )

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
      const updated = [...byItem.entries()].flatMap(([uid, list]) => this.reconcile(uid, list, now))
      const linkSql = OPEN_LINKS_SQL(
        isItem ? 'item_links' : 'active_item_links',
        isItem ? 'l.item_uid = ? AND ' : scope.botId ? 'i.owner_bot_id = ? AND ' : ''
      )
      const seen = new Set<string>()
      const candidates: BotPrWatchOpenCandidate[] = this.all(linkSql, ...arg).flatMap((r) => {
        const prSubject = normalizePrWatchSubject(String(r.ref)),
          botId = String(r.owner_bot_id),
          k = prSubject ? `${botId}\0${prSubject}` : ''
        if (!prSubject || seen.has(k)) {
          return []
        }
        seen.add(k)
        const cur = this.get(botId, prSubject)
        return (!cur || cur.pausedReason === 'item_closed') && !this.hasTerminal(prSubject)
          ? [
              {
                botId,
                itemUid: String(r.uid),
                chatId: String(r.chat_id),
                prSubject,
                lastEventId: Number(r.last_event_id ?? 0)
              }
            ]
          : []
      })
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
    now: number
  ): BotPrWatchRecord[] {
    const item = this.one(
      'SELECT owner_bot_id, status, last_event_id FROM items WHERE uid = ?',
      itemUid
    )
    const openOwner =
      item && isOpenBotItemStatus(statusOf(item.status)) ? String(item.owner_bot_id) : null
    const closedOrReassigned = watches.filter((w) => openOwner !== w.botId)
    const openOwned = watches.filter((w) => openOwner === w.botId)
    const closedOut = closedOrReassigned.flatMap((w) => {
      if (
        isWatchTerminal(w) ||
        w.pausedReason === 'item_closed' ||
        w.pausedReason === 'manual_stop'
      ) {
        return []
      }
      const wasActive = isWatchActive(w),
        sib = this.one(SIBLING_SQL, w.prSubject, w.botId, w.itemUid)
      if (sib) {
        const sibUid = String(sib.uid),
          ev = Number(sib.last_event_id ?? 0)
        const agg = this.one(OWNER_AGG_SQL, sibUid, 0),
          ownerAt = Number(agg?.owner_at ?? 0)
        const resume = ownerAt > w.humanAt && isSafetyPause(w.pausedReason)
        const saved = this.save({
          ...w,
          itemUid: sibUid,
          chatId: String(sib.chat_id),
          pausedReason: resume ? null : w.pausedReason,
          ...(resume ? ZERO : {}),
          ownerEventId: Math.max(Number(agg?.owner_id ?? 0), ev),
          scannedEventId: ev,
          humanAt: Math.max(w.humanAt, ownerAt),
          updatedAt: now
        })
        return resume ? [saved] : []
      }
      const saved = this.save({
        ...w,
        pausedReason: 'item_closed',
        awaitingPush: false,
        updatedAt: now
      })
      return wasActive ? [saved] : []
    })
    if (!item || openOwned.length === 0) {
      return closedOut
    }
    const stale = openOwned.filter(
      (w) => !isWatchTerminal(w) && w.scannedEventId < Number(item.last_event_id ?? 0)
    )
    const min = stale.length ? Math.min(...stale.map((w) => w.scannedEventId)) : 0
    const agg = stale.length ? this.one(OWNER_AGG_SQL, itemUid, min) : undefined
    const maxId = Number(agg?.max_id ?? 0),
      ownerId = Number(agg?.owner_id ?? 0),
      ownerAt = Number(agg?.owner_at ?? 0)
    if (stale.length === 0 || maxId <= min) {
      return closedOut
    }
    return [
      ...closedOut,
      ...stale.flatMap((w) => {
        if (ownerId > w.ownerEventId) {
          const resume = isSafetyPause(w.pausedReason)
          const saved = this.save({
            ...w,
            ...ZERO,
            pausedReason: resume ? null : w.pausedReason,
            ownerEventId: ownerId,
            scannedEventId: Math.max(maxId, w.scannedEventId),
            humanAt: Math.max(w.humanAt, ownerAt || now),
            updatedAt: now
          })
          return resume ? [saved] : []
        }
        if (maxId > w.scannedEventId) {
          this.save({ ...w, scannedEventId: maxId })
        }
        return []
      })
    ]
  }
}

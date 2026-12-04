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
    paused_reason TEXT, updated_at INTEGER NOT NULL, data TEXT NOT NULL,
    PRIMARY KEY (bot_id, pr_subject)
  );
  CREATE INDEX idx_bot_pr_watches_active_pr ON bot_pr_watches(pr_subject) WHERE paused_reason IS NULL;
  CREATE INDEX idx_bot_pr_watches_item ON bot_pr_watches(item_uid);
  CREATE INDEX idx_bot_pr_watches_active_updated ON bot_pr_watches(updated_at DESC) WHERE paused_reason IS NULL;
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
export type BotPrWatchOpenCandidate = {
  botId: string
  itemUid: string
  chatId: string
  prSubject: string
  lastEventId: number
}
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
    AND i.status NOT IN ('done', 'canceled') ORDER BY i.last_activity_at DESC LIMIT 1`
const OWNER_AGG_SQL = `SELECT MAX(id) AS max_id,
  MAX(CASE WHEN json_extract(actor, '$.kind') = 'owner' THEN id ELSE 0 END) AS owner_id,
  MAX(CASE WHEN json_extract(actor, '$.kind') = 'owner' THEN created_at ELSE 0 END) AS owner_at
  FROM item_events WHERE item_uid = ? AND id > ?`
const norm = (s: string) => normalizePrWatchSubject(s) ?? s.trim().toLowerCase()
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: written solely by BotPrWatchTables.save.
const rowOf = (r: Record<string, unknown>) => JSON.parse(String(r.data)) as BotPrWatchRecord

export class BotPrWatchTables {
  constructor(
    private readonly db: SyncDatabase,
    private readonly readOnly: boolean,
    private readonly tx: <T>(w: () => T) => T
  ) {}

  byPr = (pr: string) =>
    this.db.prepare('SELECT data FROM bot_pr_watches WHERE pr_subject = ?').all(norm(pr)).map(rowOf)

  arm(i: BotPrWatchArmInput): { watch: BotPrWatchRecord | null; subscriptionChanged: boolean } {
    const pr = !this.readOnly ? normalizePrWatchSubject(i.prSubject) : null
    if (!pr) {
      return { watch: null, subscriptionChanged: false }
    }
    return this.tx(() => {
      const cur = this.get(i.botId, pr)
      if (cur && cur.pausedReason !== 'item_closed') {
        return { watch: cur, subscriptionChanged: false }
      }
      const base: BotPrWatchRecord = cur ?? {
        botId: i.botId,
        prSubject: pr,
        itemUid: i.itemUid,
        chatId: i.chatId,
        pausedReason: null,
        ciCycles: 0,
        commentWakes: 0,
        headSha: i.headSha ?? null,
        awaitingPush: false,
        draft: i.draft ?? null,
        draftCheckedAt: null,
        ownerEventId: i.lastEventId,
        scannedEventId: i.lastEventId,
        humanAt: i.now,
        lastKey: null,
        createdAt: i.now,
        updatedAt: i.now
      }
      const next: BotPrWatchRecord = {
        ...base,
        itemUid: i.itemUid,
        chatId: i.chatId,
        pausedReason: null,
        headSha: base.headSha ?? i.headSha ?? null,
        draft: base.draft ?? i.draft ?? null,
        ownerEventId: Math.max(base.ownerEventId, i.lastEventId),
        scannedEventId: Math.max(base.scannedEventId, i.lastEventId),
        humanAt: Math.max(base.humanAt, i.now),
        updatedAt: i.now
      }
      return { watch: this.save(next), subscriptionChanged: true }
    })
  }

  update = (botId: string, pr: string, patch: BotPrWatchPatch): BotPrWatchRecord | null => {
    const key = norm(pr)
    return this.readOnly
      ? this.get(botId, key)
      : this.tx(() => {
          const cur = this.get(botId, key)
          return cur ? this.save({ ...cur, ...patch }) : null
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
        ...(isItem ? {} : { activeWatches: this.listActive() })
      }
    }
    return this.tx(() => {
      const arg = isItem ? [scope.itemUid] : scope.botId ? [scope.botId] : []
      const watchSql = isItem
        ? 'SELECT data FROM bot_pr_watches WHERE item_uid = ?'
        : `SELECT data FROM bot_pr_watches WHERE COALESCE(paused_reason, '') NOT IN ('merged', 'closed')${scope.botId ? ' AND bot_id = ?' : ''}`
      const byItem = new Map<string, BotPrWatchRecord[]>()
      for (const w of this.db
        .prepare(watchSql)
        .all(...arg)
        .map(rowOf)) {
        ;(byItem.get(w.itemUid) ?? byItem.set(w.itemUid, []).get(w.itemUid)!).push(w)
      }
      const updated = [...byItem.entries()].flatMap(([uid, list]) => this.reconcile(uid, list, now))
      const linkSql = isItem
        ? `SELECT l.ref, i.uid, i.owner_bot_id, i.chat_id, i.last_event_id FROM item_links l JOIN items i ON i.uid = l.item_uid
            WHERE l.item_uid = ? AND l.kind = 'pr' AND i.status NOT IN ('done', 'canceled')`
        : `SELECT l.ref, i.uid, i.owner_bot_id, i.chat_id, i.last_event_id FROM active_item_links l JOIN items i ON i.uid = l.item_uid
            WHERE l.kind = 'pr' AND i.status NOT IN ('done', 'canceled')${scope.botId ? ' AND i.owner_bot_id = ?' : ''}`
      const candidates: BotPrWatchOpenCandidate[] = this.db
        .prepare(linkSql)
        .all(...arg)
        .flatMap((r) => {
          const prSubject = normalizePrWatchSubject(String(r.ref))
          const botId = String(r.owner_bot_id)
          const cur = prSubject ? this.get(botId, prSubject) : null
          return prSubject && (!cur || cur.pausedReason === 'item_closed')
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
        ...(isItem ? {} : { activeWatches: this.listActive() })
      }
    })
  }

  private listActive = () =>
    this.db
      .prepare(
        'SELECT data FROM bot_pr_watches WHERE paused_reason IS NULL ORDER BY updated_at DESC'
      )
      .all()
      .map(rowOf)
  private get = (botId: string, pr: string) => {
    const r = this.db
      .prepare('SELECT data FROM bot_pr_watches WHERE bot_id = ? AND pr_subject = ?')
      .get(botId, pr)
    return r ? rowOf(r) : null
  }
  private save = (w: BotPrWatchRecord) => (
    this.db
      .prepare(UPSERT)
      .run(w.botId, w.prSubject, w.itemUid, w.pausedReason, w.updatedAt, JSON.stringify(w)),
    w
  )

  private reconcile(
    itemUid: string,
    watches: readonly BotPrWatchRecord[],
    now: number
  ): BotPrWatchRecord[] {
    const item = this.db
      .prepare('SELECT status, last_event_id FROM items WHERE uid = ?')
      .get(itemUid)
    if (!item || !isOpenBotItemStatus(statusOf(item.status))) {
      return watches.flatMap((w) => {
        if (!isWatchActive(w)) {
          return []
        }
        const sib = this.db.prepare(SIBLING_SQL).get(w.prSubject, w.botId, w.itemUid)
        if (sib) {
          const ev = Number(sib.last_event_id ?? 0)
          this.save({
            ...w,
            itemUid: String(sib.uid),
            chatId: String(sib.chat_id),
            ownerEventId: ev,
            scannedEventId: ev,
            updatedAt: now
          })
          return []
        }
        return [
          this.save({ ...w, pausedReason: 'item_closed', awaitingPush: false, updatedAt: now })
        ]
      })
    }
    const stale = watches.filter(
      (w) => !isWatchTerminal(w) && w.scannedEventId < Number(item.last_event_id ?? 0)
    )
    if (stale.length === 0) {
      return []
    }
    const min = Math.min(...stale.map((w) => w.scannedEventId))
    // Indexed aggregate advances scan watermark and finds owner replies buried behind bot bursts.
    const agg = this.db.prepare(OWNER_AGG_SQL).get(itemUid, min)
    const maxId = Number(agg?.max_id ?? 0),
      ownerId = Number(agg?.owner_id ?? 0),
      ownerAt = Number(agg?.owner_at ?? 0)
    return maxId <= min
      ? []
      : stale.flatMap((w) => {
          if (ownerId > w.ownerEventId) {
            const resume = isSafetyPause(w.pausedReason)
            const saved = this.save({
              ...w,
              pausedReason: resume ? null : w.pausedReason,
              ciCycles: 0,
              commentWakes: 0,
              awaitingPush: false,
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
  }
}

import { createHash } from 'node:crypto'
import { z } from 'zod'
import Database from '../sqlite/sync-database'
import type { FeishuRefusal } from '../../shared/bots/feishu-local'
import {
  FeishuDmRoute,
  FeishuGroupRoute,
  type FeishuInboundMessage,
  type FeishuMessage
} from './feishu-message'
import type { Binding } from './feishu-binding'
import { initializeFeishuInbox } from './feishu-inbox-schema'
import {
  clearFeishuRefusal,
  claimLegacyFeishuDm,
  readFeishuBindings,
  readFeishuRefusal,
  recordFeishuRefusal,
  reserveFeishuBinding,
  updateFeishuRules,
  type FeishuReservation
} from './feishu-inbox-bindings'
import {
  admitFeishuInbound,
  claimFeishuBusyNotice,
  claimFeishuGroupTopic,
  cleanupFeishuInbox,
  insertFeishuInbound,
  readFeishuPending,
  releaseFeishuGroupTopic
} from './feishu-inbox-admission'
import {
  markFeishuInboxReactionAdded,
  markFeishuInboxReactionCleanupFailed,
  markFeishuInboxReactionFailed,
  markFeishuInboxReactionRemoved,
  readFeishuInboxReactionCandidates,
  readFeishuInboxReactionState,
  startFeishuInboxReaction
} from './feishu-inbox-reactions'
import { shrinkFeishuInboxMemory } from './feishu-inbox-database'
import { markFeishuReplyFilePosted, markFeishuReplyUploaded } from './feishu-inbox-files'
import { takeFeishuInboxProgress } from './feishu-inbox-progress'
import { startFeishuPostWindow } from './feishu-inbox-post-window'

/** One database per installation. A CLI app can belong to just one Orca profile and bot. */
export class FeishuInbox {
  private db: Database.Database
  constructor(path: string) {
    this.db = new Database(path)
    initializeFeishuInbox(this.db)
    this.cleanup(Date.now())
  }
  close(): void {
    this.db.close()
  }
  shrinkMemory(): void {
    shrinkFeishuInboxMemory(this.db)
  }
  bindings(scope: string): Binding[] {
    return readFeishuBindings(this.db, scope)
  }
  add(scope: string, bot: string, setup: FeishuReservation): Binding {
    return reserveFeishuBinding(this.db, scope, bot, setup)
  }
  credential(account: string): string | null {
    const value = this.db
      .prepare('SELECT sealed_secret FROM bindings WHERE account=?')
      .get(account)?.sealed_secret
    return typeof value === 'string' ? value : null
  }
  remove(scope: string, bot: string, account: string): void {
    this.db
      .prepare('DELETE FROM bindings WHERE scope=? AND bot=? AND account=?')
      .run(scope, bot, account)
  }
  updateRules(account: string, dmAllowlist: string[], group: Binding['group'] | undefined): void {
    updateFeishuRules(this.db, account, dmAllowlist, group)
  }
  lastRefused(account: string): FeishuRefusal | null {
    return readFeishuRefusal(this.db, account)
  }
  recordRefusal(account: string, refusal: FeishuRefusal): boolean {
    return recordFeishuRefusal(this.db, account, refusal)
  }
  clearRefusal(account: string): void {
    clearFeishuRefusal(this.db, account)
  }
  pair(scope: string, b: Binding, m: FeishuMessage): boolean {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const { changes } = this.db
        .prepare(
          'UPDATE bindings SET owner=?,chat=?,pairedAt=?,awaiting_pair=0 WHERE scope=? AND account=? AND owner IS NULL'
        )
        .run(m.sender_id, m.chat_id, Number(m.create_time), scope, b.account)
      if (changes) {
        this.db
          .prepare('INSERT INTO inbox(account,mid,event,created_at) VALUES(?,?,?,?)')
          .run(b.account, m.message_id, m.event_id, Date.now())
      }
      this.db.exec('COMMIT')
      return Boolean(changes)
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  accept(b: Binding, m: FeishuInboundMessage): boolean {
    return insertFeishuInbound(this.db, b, m)
  }
  admit(b: Binding, m: FeishuInboundMessage, now: number): 'accepted' | 'busy' | 'ignored' {
    return admitFeishuInbound(this.db, b, m, now)
  }
  pending(account: string): number {
    return readFeishuPending(this.db, account)
  }
  claimBusyNotice(account: string, sender: string, now: number): boolean {
    return claimFeishuBusyNotice(this.db, account, sender, now)
  }
  claimGroupTopic(account: string, groupKey: string, now: number): boolean {
    return claimFeishuGroupTopic(this.db, account, groupKey, now)
  }
  releaseGroupTopic(account: string, groupKey: string): void {
    releaseFeishuGroupTopic(this.db, account, groupKey)
  }
  cleanup(now: number): void {
    cleanupFeishuInbox(this.db, now)
  }
  next(account: string) {
    // The native outbox attaches a turn's answer to its first delivery.
    const row = this.db
      .prepare(
        `SELECT mid,COALESCE(body,group_body) AS body,kind,stored_path AS path,group_route AS route,dm_route AS dmRoute
          FROM inbox AS pending
          WHERE account=? AND (body IS NOT NULL OR group_body IS NOT NULL) AND review=0
            AND (group_key IS NULL OR NOT EXISTS (
              SELECT 1 FROM inbox AS prior WHERE prior.account=pending.account
                AND prior.group_key IS NOT NULL AND prior.group_key=pending.group_key
                AND prior.reply_done=0 AND prior.rowid<pending.rowid
            ))
          ORDER BY rowid LIMIT 1`
      )
      .get(account)
    return (
      row &&
      z
        .object({
          mid: z.string(),
          body: z.string(),
          kind: z.enum(['text', 'image', 'file', 'post']),
          path: z.string().nullable(),
          route: z.string().nullable(),
          dmRoute: z.string().nullable()
        })
        .transform(({ route, dmRoute, ...value }) => ({
          ...value,
          ...(route ? { group: FeishuGroupRoute.parse(JSON.parse(route)) } : {}),
          ...(dmRoute ? { dm: FeishuDmRoute.parse(JSON.parse(dmRoute)) } : {})
        }))
        .parse(row)
    )
  }
  groupRoute(account: string, mid: string): FeishuGroupRoute | undefined {
    const route = this.db
      .prepare('SELECT group_route FROM inbox WHERE account=? AND mid=?')
      .get(account, mid)?.group_route
    return typeof route === 'string' ? FeishuGroupRoute.parse(JSON.parse(route)) : undefined
  }
  dmRoute(account: string, mid: string): FeishuDmRoute | undefined {
    const route = this.db
      .prepare('SELECT dm_route FROM inbox WHERE account=? AND mid=?')
      .get(account, mid)?.dm_route
    return typeof route === 'string' ? FeishuDmRoute.parse(JSON.parse(route)) : undefined
  }
  /** A pending DM from before `dm_route` existed belongs to the paired owner. */
  claimLegacyDm(account: string, mid: string, chatId: string, sender: string): FeishuDmRoute {
    return claimLegacyFeishuDm(this.db, account, mid, chatId, sender)
  }
  stored(account: string, mid: string, path: string): void {
    this.db
      .prepare('UPDATE inbox SET stored_path=? WHERE account=? AND mid=? AND body IS NOT NULL')
      .run(path, account, mid)
  }
  stageFile(account: string, mid: string, name: string, bytes: Uint8Array): void {
    const row = this.db
      .prepare('SELECT name,bytes,sha256 FROM reply_files WHERE account=? AND mid=?')
      .get(account, mid)
    if (row) {
      const sameBytes =
        row.bytes instanceof Uint8Array
          ? Buffer.from(row.bytes).equals(bytes)
          : row.sha256 === createHash('sha256').update(bytes).digest('hex')
      if (row.name === name && sameBytes) {
        return
      }
      throw new Error('A different or unverifiable file is already staged for this delivery')
    }
    const inserted = this.db
      .prepare(`INSERT INTO reply_files(account,mid,name,bytes)
      SELECT account,mid,?,? FROM inbox WHERE account=? AND mid=? AND group_route IS NULL AND reply_done=0 AND review=0`)
      .run(name, bytes, account, mid)
    if (!inserted.changes) {
      throw new Error('This Feishu delivery cannot receive another file')
    }
  }
  artifact(account: string, mid: string) {
    const row = this.db
      .prepare(
        'SELECT name,bytes,file_key AS key,posted FROM reply_files WHERE account=? AND mid=?'
      )
      .get(account, mid)
    return (
      row &&
      z
        .object({
          name: z.string(),
          bytes: z.instanceof(Uint8Array).nullable(),
          key: z.string().nullable(),
          posted: z.number()
        })
        .parse(row)
    )
  }
  uploaded(account: string, mid: string, key: string): void {
    markFeishuReplyUploaded(this.db, account, mid, key)
  }
  filePosted(account: string, mid: string): void {
    markFeishuReplyFilePosted(this.db, account, mid)
  }
  takeProgress(account: string, mid: string): boolean {
    return takeFeishuInboxProgress(this.db, account, mid)
  }
  startReaction(account: string, mid: string, now: number): boolean {
    return startFeishuInboxReaction(this.db, account, mid, now)
  }
  reactionAdded(account: string, mid: string, reactionId: string): void {
    markFeishuInboxReactionAdded(this.db, account, mid, reactionId)
  }
  reactionFailed(account: string, mid: string): void {
    markFeishuInboxReactionFailed(this.db, account, mid)
  }
  reactionState(account: string, mid: string) {
    return readFeishuInboxReactionState(this.db, account, mid)
  }
  reactionCandidates(account: string, cutoff: number, limit: number, after?: string) {
    return readFeishuInboxReactionCandidates(this.db, account, cutoff, limit, after)
  }
  reactionRemoved(account: string, mid: string): void {
    markFeishuInboxReactionRemoved(this.db, account, mid)
  }
  reactionCleanupFailed(account: string, mid: string, now: number): void {
    markFeishuInboxReactionCleanupFailed(this.db, account, mid, now)
  }
  admitted(account: string, mid: string): void {
    this.db
      .prepare(
        'UPDATE inbox SET body=NULL,group_body=NULL,stored_path=NULL WHERE account=? AND mid=?'
      )
      .run(account, mid)
  }
  review(account: string, mid: string): boolean {
    return !!this.db
      .prepare('UPDATE inbox SET review=1 WHERE account=? AND mid=? AND review=0')
      .run(account, mid).changes
  }
  needsReview(account: string): boolean {
    return Boolean(
      this.db.prepare('SELECT 1 FROM inbox WHERE account=? AND review=1 LIMIT 1').get(account)
    )
  }
  replyState(account: string, mid: string) {
    const row = this.db
      .prepare('SELECT first_post,review,reply_done FROM inbox WHERE account=? AND mid=?')
      .get(account, mid)
    return (
      row && {
        firstPost: typeof row.first_post === 'number' ? row.first_post : null,
        review: !!row.review,
        done: !!row.reply_done
      }
    )
  }
  /** Keep the local outcome even if the independent native journal cannot settle yet. */
  finishReply(account: string, mid: string, review: boolean): boolean {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const changed = review && this.review(account, mid)
      this.db.prepare('UPDATE inbox SET reply_done=1 WHERE account=? AND mid=?').run(account, mid)
      this.db
        .prepare('DELETE FROM reply_files WHERE account=? AND mid=? AND bytes IS NOT NULL')
        .run(account, mid)
      this.db.exec('COMMIT')
      return changed
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  /** A reply whose outcome was lost must only be retried within Feishu's one-hour UUID window. */
  postWindowStart(account: string, mid: string, now: number): number | null {
    return startFeishuPostWindow(this.db, account, mid, now)
  }
}

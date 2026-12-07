import type Database from '../sqlite/sync-database'
import { groupKey, type Binding } from './feishu-binding'
import type { FeishuInboundMessage } from './feishu-message'
import { feishuDmAllowed } from './feishu-policy'
import {
  FEISHU_MAX_GROUP_SESSIONS_PER_BOT,
  FEISHU_MAX_REFUSALS_PER_ACCOUNT,
  FEISHU_RECORD_MAX_AGE_MS,
  FEISHU_REVIEW_RETENTION_MS,
  FEISHU_SETTLED_RETENTION_MS,
  feishuBusyNoticeDue,
  feishuPendingLimitReached,
  feishuSenderRate
} from './feishu-resource-limits'

type AdmittedInbound = Exclude<FeishuInboundMessage, { refusal: unknown }>

function accepts(binding: Binding, message: FeishuInboundMessage): message is AdmittedInbound {
  if ('refusal' in message) {
    return false
  }
  if (
    !binding.owner ||
    binding.pairedAt === null ||
    Number(message.create_time) <= binding.pairedAt
  ) {
    return false
  }
  if (message.chat_type === 'p2p') {
    return feishuDmAllowed(binding, message)
  }
  const group = binding.group
  return (
    binding.profile === null &&
    group !== undefined &&
    group.chatIds.includes(message.chat_id) &&
    group.senders.includes(message.sender_id) &&
    message.group.chatId === message.chat_id &&
    message.group.sender === message.sender_id &&
    message.message_type === 'text'
  )
}

export function insertFeishuInbound(
  db: Database.Database,
  b: Binding,
  m: FeishuInboundMessage
): boolean {
  if (!accepts(b, m)) {
    return false
  }
  const group = m.chat_type === 'p2p' ? undefined : m.group
  const accepted = db
    .prepare(
      'INSERT OR IGNORE INTO inbox(account,mid,event,body,kind,group_route,dm_route,group_key,group_body,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)'
    )
    .run(
      b.account,
      m.message_id,
      m.event_id,
      group ? null : m.content,
      m.message_type,
      group ? JSON.stringify(group) : null,
      group ? null : JSON.stringify({ chatId: m.chat_id, sender: m.sender_id }),
      group ? groupKey(b, group).externalId : null,
      group ? m.content : null,
      Date.now()
    )
  return accepted.changes !== 0
}

export function readFeishuPending(db: Database.Database, account: string): number {
  return Number(
    db
      .prepare(
        'SELECT COUNT(*) AS count FROM inbox WHERE account=? AND (body IS NOT NULL OR group_body IS NOT NULL) AND review=0'
      )
      .get(account)?.count ?? 0
  )
}

function takeSenderSlot(
  db: Database.Database,
  account: string,
  sender: string,
  now: number
): boolean {
  const previous = db
    .prepare('SELECT window_start,count FROM sender_rates WHERE account=? AND sender=?')
    .get(account, sender)
  const next = feishuSenderRate(
    previous
      ? { windowStart: Number(previous.window_start), count: Number(previous.count) }
      : undefined,
    now
  )
  if (!next.allowed) {
    return false
  }
  db.prepare(
    `INSERT INTO sender_rates(account,sender,window_start,count) VALUES(?,?,?,?)
      ON CONFLICT(account,sender) DO UPDATE SET window_start=excluded.window_start,count=excluded.count`
  ).run(account, sender, next.rate.windowStart, next.rate.count)
  return true
}

function isDuplicateInbound(db: Database.Database, account: string, m: AdmittedInbound): boolean {
  return Boolean(
    db
      .prepare('SELECT 1 FROM inbox WHERE account=? AND (mid=? OR event=?) LIMIT 1')
      .get(account, m.message_id, m.event_id)
  )
}

/**
 * Authorization first, so an unlisted source is ignored rather than throttled.
 * Feishu may redeliver an event, so a duplicate is ignored before it can use a rate slot or
 * look like a full queue; capacity is checked before charging the sender as well.
 */
export function admitFeishuInbound(
  db: Database.Database,
  b: Binding,
  m: FeishuInboundMessage,
  now: number
): 'accepted' | 'busy' | 'ignored' {
  if (!accepts(b, m)) {
    return 'ignored'
  }
  if (isDuplicateInbound(db, b.account, m)) {
    return 'ignored'
  }
  if (feishuPendingLimitReached(readFeishuPending(db, b.account))) {
    return 'busy'
  }
  if (!takeSenderSlot(db, b.account, m.sender_id, now)) {
    return 'busy'
  }
  return insertFeishuInbound(db, b, m) ? 'accepted' : 'ignored'
}

export function claimFeishuBusyNotice(
  db: Database.Database,
  account: string,
  sender: string,
  now: number
): boolean {
  const previous = db
    .prepare('SELECT at FROM busy_notices WHERE account=? AND sender=?')
    .get(account, sender)
  if (!feishuBusyNoticeDue(previous ? Number(previous.at) : undefined, now)) {
    return false
  }
  db.prepare(
    `INSERT INTO busy_notices(account,sender,at) VALUES(?,?,?)
      ON CONFLICT(account,sender) DO UPDATE SET at=excluded.at`
  ).run(account, sender, now)
  return true
}

/** Reserves one group topic; an existing one always passes. */
export function claimFeishuGroupTopic(
  db: Database.Database,
  account: string,
  groupKey: string,
  now: number
): boolean {
  const existing = db
    .prepare('SELECT 1 FROM group_topics WHERE account=? AND group_key=?')
    .get(account, groupKey)
  if (existing) {
    db.prepare('UPDATE group_topics SET last_seen_at=? WHERE account=? AND group_key=?').run(
      now,
      account,
      groupKey
    )
    return true
  }
  const count = Number(
    db.prepare('SELECT COUNT(*) AS count FROM group_topics WHERE account=?').get(account)?.count ??
      0
  )
  if (count >= FEISHU_MAX_GROUP_SESSIONS_PER_BOT) {
    return false
  }
  db.prepare(
    'INSERT INTO group_topics(account,group_key,created_at,last_seen_at) VALUES(?,?,?,?)'
  ).run(account, groupKey, now, now)
  return true
}

export function releaseFeishuGroupTopic(
  db: Database.Database,
  account: string,
  groupKey: string
): void {
  db.prepare('DELETE FROM group_topics WHERE account=? AND group_key=?').run(account, groupKey)
}

export function cleanupFeishuInbox(db: Database.Database, now: number): void {
  db.prepare(
    "DELETE FROM inbox WHERE reply_done=1 AND reaction_state NOT IN ('adding','added') AND ((review=0 AND created_at<=?) OR (review=1 AND created_at<=?))"
  ).run(now - FEISHU_SETTLED_RETENTION_MS, now - FEISHU_REVIEW_RETENTION_MS)
  db.prepare('DELETE FROM group_topics WHERE last_seen_at<=?').run(now - FEISHU_RECORD_MAX_AGE_MS)
  db.prepare('DELETE FROM refusals WHERE at<=?').run(now - FEISHU_RECORD_MAX_AGE_MS)
  const trimRefusals = db.prepare(
    'DELETE FROM refusals WHERE account=? AND rowid NOT IN (SELECT rowid FROM refusals WHERE account=? ORDER BY at DESC,rowid DESC LIMIT ?)'
  )
  for (const { account } of db.prepare('SELECT DISTINCT account FROM refusals').all()) {
    trimRefusals.run(account, account, FEISHU_MAX_REFUSALS_PER_ACCOUNT)
  }
  db.prepare('DELETE FROM sender_rates WHERE window_start<?').run(now - 60 * 60_000)
  db.prepare('DELETE FROM busy_notices WHERE at<=?').run(now - FEISHU_RECORD_MAX_AGE_MS)
}

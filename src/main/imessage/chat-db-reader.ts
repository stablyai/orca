import { isTransientReadError } from './imessage-retry'
import { createHmac } from 'node:crypto'
import { statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { IMessageConnection } from '../../shared/connector-imessage-contract'
import { connectionKey, createConnection, transaction, type SelfChat } from './imessage-state'
import { requireIMessageHost } from './imessage-switch'
import { canonicalEmail, decodeBody, MAX_BODY_BYTES } from './text-codec'

const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1)
const RECOVERY_MS = 120_000
const RETENTION_MS = 7 * 86400_000
const PAGE_SIZE = 100
const OVERLAP = 64

export type SelfRow = {
  id: number
  key: string
  fromMe: boolean
  created: number
  text: string
}

function identity(path: string): string {
  const stat = statSync(path, { bigint: true })
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
}

function verifyChat(db: DatabaseSync, target: SelfChat): number {
  const { address, accountId, chatGuid } = target
  const chats = db
    .prepare(`SELECT ROWID AS id, chat_identifier, account_login FROM chat
    WHERE guid = ? AND service_name = 'iMessage' AND style = 45 LIMIT 2`)
    .all(chatGuid)
  const chat = chats[0]
  if (
    !accountId ||
    !chatGuid ||
    chats.length !== 1 ||
    typeof chat.id !== 'number' ||
    canonicalEmail(address) !== address ||
    canonicalEmail(chat.chat_identifier) !== address ||
    (chat.account_login && canonicalEmail(chat.account_login) !== address)
  ) {
    throw new Error('IMESSAGE_CHAT_CHANGED')
  }
  const participants = db
    .prepare(`SELECT h.id, h.service FROM chat_handle_join j
    LEFT JOIN handle h ON h.ROWID = j.handle_id WHERE j.chat_id = ? LIMIT 2`)
    .all(chat.id)
  if (
    participants.length !== 1 ||
    participants[0].service !== 'iMessage' ||
    canonicalEmail(participants[0].id) !== address
  ) {
    throw new Error('IMESSAGE_PARTICIPANTS_CHANGED')
  }
  return chat.id
}

type Snapshot = { db: DatabaseSync; chat: number; file: string; high: number }

function snapshot<T>(path: string, target: SelfChat, work: (source: Snapshot) => T): T {
  requireIMessageHost()
  const file = identity(path)
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 200; BEGIN')
    const chat = verifyChat(db, target)
    const high = db.prepare('SELECT coalesce(max(ROWID),0) AS high FROM message').get()?.high
    if (typeof high !== 'number' || file !== identity(path)) {
      throw new Error('IMESSAGE_DATABASE_CHANGED')
    }
    const result = work({ db, chat, file, high })
    if (file !== identity(path)) {
      throw new Error('IMESSAGE_DATABASE_CHANGED')
    }
    return result
  } finally {
    db.close()
  }
}

export function connect(
  state: DatabaseSync,
  path: string,
  target: SelfChat,
  now: number
): IMessageConnection {
  return transaction(state, () =>
    snapshot(path, target, ({ high, file }) => {
      const connection = createConnection(state, target)
      state
        .prepare('INSERT INTO checkpoint VALUES (?, ?, ?, ?, ?, 0)')
        .run(connection.generation, file, high, high, now)
      return connection
    })
  )
}

function loadRows(
  source: Snapshot,
  address: string,
  after: number,
  through: number,
  since: number,
  now: number,
  secret: Uint8Array,
  state: DatabaseSync
) {
  const { db, chat } = source
  const envelopes = db.prepare(`SELECT m.ROWID AS id, m.guid, m.account, m.destination_caller_id,
    m.is_from_me, m.date, m.handle_id, h.id AS sender, h.service AS sender_service
    FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID
    LEFT JOIN handle h ON h.ROWID = m.handle_id
    WHERE m.ROWID > ? AND m.ROWID <= ? AND j.chat_id = ?
      AND m.service = 'iMessage' AND m.is_from_me IN (0,1)
      AND m.associated_message_type = 0 AND m.item_type = 0 AND m.group_action_type = 0
      AND m.date_edited = 0 AND m.cache_has_attachments = 0 AND m.balloon_bundle_id IS NULL
      AND (SELECT count(*) FROM chat_message_join x WHERE x.message_id = m.ROWID) = 1
    ORDER BY m.ROWID`)
  envelopes.setReadBigInts(true)
  const body = db.prepare(`SELECT cast(nullif(text,'') AS BLOB) AS plain,
    CASE WHEN text IS NULL OR text = '' THEN attributedBody END AS rich
    FROM message WHERE ROWID = ? AND
      CASE WHEN text IS NULL OR text = '' THEN length(attributedBody) ELSE length(cast(text AS BLOB)) END <= ?`)
  const known = state.prepare('SELECT 1 FROM observed WHERE key = ? OR source_id = ?')
  const rows: SelfRow[] = []
  let invalid = 0
  for (const row of envelopes.all(after, through, chat)) {
    if (
      typeof row.guid !== 'string' ||
      !row.guid ||
      typeof row.date !== 'bigint' ||
      canonicalEmail(row.destination_caller_id) !== address ||
      (row.account && canonicalEmail(row.account) !== address)
    ) {
      continue
    }
    const fromMe = Number(row.is_from_me) === 1
    if (
      (!fromMe || row.handle_id) &&
      (row.sender_service !== 'iMessage' || canonicalEmail(row.sender) !== address)
    ) {
      continue
    }
    const created = Number(row.date / 1000000n) + APPLE_EPOCH_MS
    const id = Number(row.id)
    const key = createHmac('sha256', secret).update(row.guid).digest('hex')
    if (created < since || created > now + 1000 || known.get(key, id)) {
      continue
    }
    const data = body.get(id, MAX_BODY_BYTES)
    const text = decodeBody(data?.plain, data?.rich)
    if (text === null) {
      invalid++
      continue
    }
    rows.push({ id, key, created, fromMe, text })
  }
  return { rows, invalid }
}

export type Reader = {
  state: DatabaseSync
  path: string
  target: SelfChat
  connection: IMessageConnection
}

export function scan(
  reader: Reader,
  now: number,
  consume: (row: SelfRow, secret: Uint8Array) => void
) {
  const { state, path, target, connection } = reader
  const { generation } = connection
  try {
    return transaction(state, () => {
      const secret = connectionKey(state, connection, target)
      const saved = state
        .prepare('SELECT * FROM checkpoint WHERE generation = ? AND paused = 0')
        .get(generation)
      if (
        !saved ||
        typeof saved.cursor !== 'number' ||
        typeof saved.connected !== 'number' ||
        typeof saved.baseline !== 'number'
      ) {
        throw new Error('IMESSAGE_PAUSED')
      }
      const { cursor, connected, baseline } = saved
      if (identity(path) !== saved.file) {
        throw new Error('IMESSAGE_DATABASE_CHANGED')
      }
      return snapshot(path, target, (source) => {
        if (source.file !== saved.file || source.high < cursor) {
          throw new Error('IMESSAGE_DATABASE_CHANGED')
        }
        const page = source.db
          .prepare('SELECT ROWID AS id FROM message WHERE ROWID > ? ORDER BY ROWID LIMIT ?')
          .all(cursor, PAGE_SIZE)
        const through = Number(page.at(-1)?.id ?? cursor)
        const after = Math.max(baseline, cursor - OVERLAP)
        state.prepare('DELETE FROM missing_join WHERE expires < ?').run(now)
        const pending = state.prepare('SELECT source_id FROM missing_join LIMIT 201').all()
        if (pending.length > 200) {
          throw new Error('IMESSAGE_OVERFLOW')
        }
        const linked = source.db.prepare(
          'SELECT chat_id FROM chat_message_join WHERE message_id = ? LIMIT 1'
        )
        const remember = state.prepare('INSERT OR IGNORE INTO missing_join VALUES (?,?)')
        for (const { id } of page) {
          if (!linked.get(id)) {
            remember.run(id, now + RECOVERY_MS)
          }
        }
        const late: SelfRow[] = []
        for (const { source_id: id } of pending) {
          if (!linked.get(id)) {
            continue
          }
          state.prepare('DELETE FROM missing_join WHERE source_id = ?').run(id)
          if (typeof id === 'number' && id > baseline && id <= after) {
            late.push(
              ...loadRows(
                source,
                target.address,
                id - 1,
                id,
                Math.max(connected, now - RECOVERY_MS),
                now,
                secret,
                state
              ).rows
            )
          }
        }
        const { rows, invalid } = loadRows(
          source,
          target.address,
          after,
          through,
          Math.max(connected, now - RECOVERY_MS),
          now,
          secret,
          state
        )
        const insert = state.prepare('INSERT OR IGNORE INTO observed VALUES (?,?,?,?)')
        let accepted = 0
        for (const row of [...late, ...rows]) {
          if (insert.run(row.key, generation, row.id, row.created).changes) {
            consume(row, secret)
            accepted++
          }
        }
        if (through !== cursor) {
          state
            .prepare('UPDATE checkpoint SET cursor = ? WHERE generation = ?')
            .run(through, generation)
          state.prepare('DELETE FROM observed WHERE created < ?').run(now - RETENTION_MS)
        }
        return { accepted, invalid, more: through < source.high }
      })
    })
  } catch (error) {
    if (
      isTransientReadError(error) ||
      (error instanceof Error && error.message === 'IMESSAGE_CONNECTION_CHANGED')
    ) {
      throw error
    }
    requireIMessageHost()
    state.prepare('UPDATE checkpoint SET paused = 1 WHERE generation = ?').run(generation)
    throw new Error('IMESSAGE_PAUSED')
  }
}

export function verifySendTarget(reader: Reader): void {
  const { state, path, target, connection } = reader
  const saved = state
    .prepare('SELECT file,cursor FROM checkpoint WHERE generation=? AND paused=0')
    .get(connection.generation)
  snapshot(path, target, (source) => {
    if (
      saved?.file !== source.file ||
      typeof saved.cursor !== 'number' ||
      source.high < saved.cursor
    ) {
      throw new Error('IMESSAGE_DATABASE_CHANGED')
    }
  })
}

import { verifyChat } from './verified-chat'
import { isTransientReadError } from './imessage-retry'
import { createHmac } from 'node:crypto'
import { identity, withMessagesSnapshot, type Source } from './messages-snapshot'
import type { DatabaseSync } from 'node:sqlite'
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
  sender: string
  fromMe: boolean
  created: number
  text: string
}

type Snapshot = Source & { chat: number }

function snapshot<T>(path: string, target: SelfChat, work: (source: Snapshot) => T): T {
  return withMessagesSnapshot(path, (source) =>
    work({ ...source, chat: verifyChat(source.db, target) })
  )
}

export function connect(
  state: DatabaseSync,
  path: string,
  target: SelfChat,
  now: number,
  resuming?: IMessageConnection
): IMessageConnection {
  return transaction(state, () =>
    snapshot(path, target, ({ high, file }) => {
      if (resuming) {
        connectionKey(state, resuming, target)
        // Skip paused inputs without deleting the conversation, admitted requests or send ledger.
        state.exec('DELETE FROM missing_join; DELETE FROM pending')
        const reset = state
          .prepare(`UPDATE checkpoint SET baseline=?, cursor=?, connected=?, paused=0
          WHERE generation=? AND paused<>0 AND file=? AND cursor<=?`)
          .run(high, high, now, resuming.generation, file, high)
        if (!reset.changes) {
          throw new Error('IMESSAGE_DATABASE_CHANGED')
        }
        return resuming
      }
      const connection = createConnection(state, target)
      state
        .prepare('INSERT INTO checkpoint VALUES (?, ?, ?, ?, ?, 0)')
        .run(connection.generation, file, high, high, now)
      return connection
    })
  )
}

export function loadRows(
  source: Snapshot,
  target: SelfChat,
  after: number,
  through: number,
  since: number,
  now: number,
  secret: Uint8Array,
  state?: DatabaseSync
) {
  const { address } = target
  const login = target.dedicatedAccount ?? address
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
  const known = state?.prepare('SELECT 1 FROM observed WHERE key = ? OR source_id = ?')
  const rows: SelfRow[] = []
  let invalid = 0
  for (const row of envelopes.all(after, through, chat)) {
    if (
      typeof row.guid !== 'string' ||
      !row.guid ||
      typeof row.date !== 'bigint' ||
      canonicalEmail(row.destination_caller_id) !== login ||
      (row.account && canonicalEmail(row.account) !== login)
    ) {
      continue
    }
    const fromMe = Number(row.is_from_me) === 1
    if (target.dedicatedAccount && fromMe) {
      continue
    }
    if (
      (!fromMe || row.handle_id) &&
      (row.sender_service !== 'iMessage' || canonicalEmail(row.sender) !== address)
    ) {
      continue
    }
    const created = Number(row.date / 1000000n) + APPLE_EPOCH_MS
    const id = Number(row.id)
    const key = createHmac('sha256', secret).update(row.guid).digest('hex')
    if (created < since || created > now + 1000 || known?.get(key, id)) {
      continue
    }
    const data = body.get(id, MAX_BODY_BYTES)
    const text = decodeBody(data?.plain, data?.rich)
    if (text === null) {
      invalid++
      continue
    }
    rows.push({ id, key, created, fromMe, text, sender: canonicalEmail(row.sender) ?? address })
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
                target,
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
          target,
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
        if (state.prepare('SELECT 1 FROM pending LIMIT 1 OFFSET 200').get()) {
          throw new Error('IMESSAGE_OVERFLOW')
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

export function recoverPending(
  reader: Reader,
  now: number,
  digest: (secret: Uint8Array, text: string) => string
): SelfRow[] {
  const { state, connection, target, path } = reader
  const secret = connectionKey(state, connection, target)
  const pending = state
    .prepare(`SELECT o.source_id, o.key, r.digest FROM pending p JOIN observed o ON o.key=p.key
    JOIN request r ON r.key=p.key ORDER BY o.source_id LIMIT 200`)
    .all()
  if (!pending.length) {
    return []
  }
  return snapshot(path, target, (source) => {
    const saved = state
      .prepare('SELECT file FROM checkpoint WHERE generation=? AND paused=0')
      .get(connection.generation)
    if (saved?.file !== source.file) {
      throw new Error('IMESSAGE_DATABASE_CHANGED')
    }
    const rows: SelfRow[] = []
    for (const entry of pending) {
      const id = Number(entry.source_id)
      const [row] = loadRows(source, target, id - 1, id, now - RECOVERY_MS, now, secret).rows
      if (row && row.key === entry.key && digest(secret, row.text) === entry.digest) {
        rows.push(row)
      } else {
        state.prepare('DELETE FROM pending WHERE key=?').run(entry.key)
      }
    }
    return rows
  })
}

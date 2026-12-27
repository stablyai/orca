import { verifyChat } from './verified-chat'
import { readProblem, isTransientReadError } from './imessage-retry'
import { createHmac } from 'node:crypto'
import { withMessagesSnapshot, type Source } from './messages-snapshot'
import type SyncDatabase from '../sqlite/sync-database'
import type { IMessageConnection } from '#shared/connector-imessage-contract'
import {
  reconcileCursor,
  isAccessPause,
  connectionKey,
  createConnection,
  transaction,
  type SelfChat
} from './imessage-state'
import { iMessagePriority } from './imessage-inbound-controls'
import { requireIMessageHost } from './imessage-switch'
import { canonicalPeer } from '#shared/imessage-address'
import { decodeBody, MAX_BODY_BYTES } from './text-codec'

const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1)
const RECOVERY_MS = 60 * 60_000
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
  photo: boolean
}

type Snapshot = Source & { chat: number }

function snapshot<T>(path: string, target: SelfChat, work: (source: Snapshot) => T): T {
  return withMessagesSnapshot(path, (source) =>
    work({ ...source, chat: verifyChat(source.db, target) })
  )
}

export function connect(
  state: SyncDatabase,
  path: string,
  target: SelfChat,
  now: number,
  resuming?: IMessageConnection
): IMessageConnection {
  return transaction(state, () =>
    snapshot(path, target, ({ high, file }) => {
      if (resuming) {
        connectionKey(state, resuming, target)
        const saved = state
          .prepare('SELECT paused FROM checkpoint WHERE generation=?')
          .get(resuming.generation)
        if (!isAccessPause(saved?.paused)) {
          state.exec('DELETE FROM missing_join; DELETE FROM pending')
          state
            .prepare('UPDATE checkpoint SET file=?,baseline=?,cursor=?,connected=?')
            .run(file, high, high, now)
        }
        state.exec('UPDATE checkpoint SET paused=0')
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
  state?: SyncDatabase,
  cursor = after
) {
  const { address } = target
  const login = target.dedicatedAccount ?? address
  const destinations = new Set([login, ...(target.destinations ?? [])])
  const { db, chat } = source
  const envelopes = db.prepare(`SELECT m.ROWID AS id, m.guid, m.account, m.destination_caller_id,
    m.is_from_me, m.date, m.handle_id, h.id AS sender, h.service AS sender_service,
    (m.cache_has_attachments = 1 AND EXISTS (SELECT 1 FROM message_attachment_join p
      JOIN attachment a ON a.ROWID = p.attachment_id
      WHERE p.message_id = m.ROWID AND a.mime_type LIKE 'image/%')) AS photo FROM message m
    JOIN chat_message_join j ON j.message_id = m.ROWID LEFT JOIN handle h ON h.ROWID = m.handle_id
    WHERE m.ROWID > ? AND m.ROWID <= ? AND j.chat_id = ?
      AND m.service = 'iMessage' AND m.is_from_me IN (0,1)
      AND m.associated_message_type = 0 AND m.item_type = 0 AND m.group_action_type = 0
      AND m.date_edited = 0 AND (m.cache_has_attachments = 0 OR photo) AND m.balloon_bundle_id IS NULL
      AND (SELECT count(*) FROM chat_message_join x WHERE x.message_id = m.ROWID) = 1
    ORDER BY m.ROWID`)
  envelopes.setReadBigInts(true)
  const body = db.prepare(`SELECT cast(nullif(text,'') AS BLOB) AS plain,
    CASE WHEN text IS NULL OR text = '' THEN attributedBody END AS rich
    FROM message WHERE ROWID = ? AND
      CASE WHEN text IS NULL OR text = '' THEN length(attributedBody) ELSE length(cast(text AS BLOB)) END <= ?`)
  const known = state?.prepare('SELECT 1 FROM observed WHERE key = ?')
  const rows: SelfRow[] = []
  let invalid = 0
  for (const row of envelopes.all(after, through, chat)) {
    if (
      typeof row.guid !== 'string' ||
      !row.guid ||
      typeof row.date !== 'bigint' ||
      !destinations.has(canonicalPeer(row.destination_caller_id) ?? '') ||
      (row.account && !destinations.has(canonicalPeer(row.account) ?? ''))
    ) {
      continue
    }
    const fromMe = Number(row.is_from_me) === 1
    if (target.dedicatedAccount && fromMe) {
      continue
    }
    if (
      (!fromMe || row.handle_id) &&
      (row.sender_service !== 'iMessage' || canonicalPeer(row.sender) !== address)
    ) {
      continue
    }
    const created = Number(row.date / 1000000n) + APPLE_EPOCH_MS
    const id = Number(row.id)
    const key = createHmac('sha256', secret).update(row.guid).digest('hex')
    if (created > now + 1000 || known?.get(key)) {
      continue
    }
    if (created < since) {
      if (id > cursor && created < now - RECOVERY_MS) {
        console.warn('[imessage] skipping message older than one hour')
      }
      continue
    }
    const data = body.get(id, MAX_BODY_BYTES)
    const photo = Number(row.photo) === 1
    const text = decodeBody(data?.plain, data?.rich, photo)
    if (text === null) {
      invalid++
      continue
    }
    rows.push({ id, key, created, fromMe, text, sender: address, photo })
  }
  return { rows, invalid }
}

export type Reader = {
  state: SyncDatabase
  path: string
  target: SelfChat
  connection: IMessageConnection
  firstScan?: boolean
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
      const { connected, cursor: previous, baseline: initial, file } = saved
      return snapshot(path, target, (source) => {
        const prior = { cursor: previous, baseline: initial, file }
        const since = Math.max(connected, now - (reader.firstScan ? 120_000 : RECOVERY_MS))
        const appleDate = (time: number) => BigInt(time - APPLE_EPOCH_MS) * 1000000n
        const { cursor, baseline } = reconcileCursor(
          state,
          source,
          prior,
          appleDate(since),
          appleDate(connected)
        )
        if (reader.firstScan && since > connected) {
          state.prepare('UPDATE checkpoint SET connected=?').run(since)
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
            late.push(...loadRows(source, target, id - 1, id, since, now, secret, state).rows)
          }
        }
        const batch = loadRows(source, target, after, through, since, now, secret, state, cursor)
        const release = state.prepare('UPDATE observed SET source_id=-rowid WHERE source_id=?')
        const insert = state.prepare('INSERT OR IGNORE INTO observed VALUES (?,?,?,?)')
        let accepted = 0
        for (const row of [...late, ...batch.rows]) {
          // Preserve reply history when Messages reuses a deleted row ID.
          release.run(row.id)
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
          state.prepare('DELETE FROM attempt WHERE sent < ?').run(now - RETENTION_MS)
        }
        return { accepted, invalid: batch.invalid, more: through < source.high }
      })
    })
  } catch (error) {
    if (
      isTransientReadError(error) ||
      (error instanceof Error && error.message === 'IMESSAGE_CONNECTION_CHANGED') ||
      ['chat', 'database'].includes(readProblem(error) ?? '')
    ) {
      throw error
    }
    requireIMessageHost()
    state.prepare('UPDATE checkpoint SET paused = 1 WHERE generation = ?').run(generation)
    throw new Error('IMESSAGE_PAUSED')
  }
}

export function verifySendTarget(reader: Reader): number {
  const saved = reader.state
    .prepare('SELECT file,cursor FROM checkpoint WHERE generation=? AND paused=0')
    .get(reader.connection.generation)
  return snapshot(reader.path, reader.target, ({ file, high }) => {
    if (saved?.file !== file || typeof saved.cursor !== 'number' || high < saved.cursor) {
      throw new Error('IMESSAGE_DATABASE_CHANGED')
    }
    return high
  })
}

export function recoverPending(
  reader: Reader,
  now: number,
  digest: (secret: Uint8Array, text: string, photo: boolean) => string
): SelfRow[] {
  const { state, connection, target, path } = reader
  const secret = connectionKey(state, connection, target)
  // The old queue held at most 200 rows. Include them all before new answers can crowd out a Stop.
  // Then prioritize known Stops and answers, restoring source order within the page.
  const page = state.prepare(`SELECT * FROM (
      SELECT o.source_id, o.key, o.created, r.digest, c.stop FROM pending p
      JOIN observed o ON o.key=p.key JOIN request r ON r.key=p.key
      LEFT JOIN pending_control c ON c.key=p.key
      WHERE o.source_id >= COALESCE((
        SELECT max(s.source_id) FROM pending_control t JOIN observed s ON s.key=t.key WHERE t.stop=1
      ), o.source_id)
      ORDER BY c.stop IS NULL DESC, c.stop DESC, o.source_id LIMIT 200
    ) ORDER BY source_id`)
  let pending = page.all()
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
    function verified(entry: (typeof pending)[number]): SelfRow | undefined {
      const id = Number(entry.source_id)
      const [row] = loadRows(source, target, id - 1, id, now - RECOVERY_MS, now, secret).rows
      if (
        row &&
        row.key === entry.key &&
        row.created === entry.created &&
        digest(secret, row.text, row.photo) === entry.digest
      ) {
        return row
      }
      state.prepare('DELETE FROM pending WHERE key=?').run(entry.key)
      return undefined
    }
    const legacy = pending.filter((entry) => entry.stop === null)
    const checked = new Map<number, SelfRow>()
    if (legacy.length) {
      transaction(state, () => {
        const insert = state.prepare('INSERT INTO pending_control VALUES(?,?)')
        for (const entry of legacy) {
          const row = verified(entry)
          if (row) {
            insert.run(row.key, iMessagePriority(row.text))
            checked.set(row.id, row)
          }
        }
      })
      // A late chat join can put a known Stop just outside a full page of unclassified rows.
      pending = page.all()
    }
    const rows: SelfRow[] = []
    for (const entry of pending) {
      const row = checked.get(Number(entry.source_id)) ?? verified(entry)
      if (row) {
        rows.push(row)
      } else if (entry.stop === 1) {
        // Rebuild the ordered page without the invalid Stop before delivering anything newer.
        return []
      }
    }
    return rows
  })
}

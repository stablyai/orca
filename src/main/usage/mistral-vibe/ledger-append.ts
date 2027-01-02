import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { LOCAL_READ_OPEN_FLAGS } from '../../filesystem/local-file-io/local-regular-file-read'
import { ledgerTransaction, openVibeLedger } from './ledger-database'
import { vibeLiveUsageRoot, vibeUsageHash } from './live-usage-index'
import type { VibeLedgerBatch } from './types'

async function legacyHead(home: string, session: string): Promise<string | undefined> {
  try {
    const handle = await open(
      join(vibeLiveUsageRoot(home), `${vibeUsageHash(session)}.head`),
      LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0)
    )
    try {
      const stat = await handle.stat()
      if (stat.isFile() && stat.size === 64) {
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(64), 0, 64, 0)
        const hash = buffer.toString('utf8', 0, bytesRead)
        if (/^[a-f0-9]{64}$/.test(hash)) {
          return hash
        }
      }
    } finally {
      await handle.close()
    }
  } catch {
    // Older writers may have no committed head.
  }
  return undefined
}

export async function appendVibeLedgerBatch(batch: VibeLedgerBatch): Promise<[string, string][]> {
  const heads = new Map(batch.heads)
  const oldHeads = new Map<string, string | undefined>()
  for (const id of new Set(batch.events.map((row) => row.sessionId))) {
    if (!heads.has(id)) {
      oldHeads.set(id, await legacyHead(batch.home, id))
    }
  }
  const db = (await openVibeLedger(batch.userData, batch.home, true))!
  try {
    return ledgerTransaction(db, () => {
      const insert = db.prepare(
        'INSERT OR IGNORE INTO events(event_key, session_id, turn_id, token, body) VALUES(?,?,?,?,?)'
      )
      const touched = new Map<string, { hash: string; receivedAt: number }>()
      for (const { token, receivedAt, ...row } of batch.events) {
        const id = row.sessionId
        if (!heads.has(id)) {
          const stored = db
            .prepare('SELECT head,received_at,legacy_head FROM sessions WHERE id=?')
            .get(id)
          const legacy = oldHeads.get(id)
          // A different connection that was already open may deliver its batch much later.
          const previous =
            legacy && legacy !== stored?.legacy_head
              ? legacy
              : typeof stored?.head === 'string' && Number(stored.received_at) < batch.openedAt
                ? stored.head
                : undefined
          if (previous) {
            heads.set(id, previous)
          }
        }
        const hash = vibeUsageHash(row.eventKey)
        const previous = heads.get(id)
        const body = JSON.stringify({
          ...row,
          previousEventHash: previous === hash ? undefined : previous
        })
        if (insert.run(row.eventKey, id, row.turnId, token, body).changes) {
          heads.set(id, hash)
          touched.set(id, { hash, receivedAt })
        } else if (
          db.prepare('SELECT token FROM events WHERE event_key=?').get(row.eventKey)?.token ===
          token
        ) {
          // A committed batch may be retried after its acknowledgement was lost.
          heads.set(id, hash)
        }
      }
      for (const [id, { hash, receivedAt }] of touched) {
        db.prepare(`INSERT INTO sessions(id,revision,head,received_at,legacy_head)
          VALUES(?,lower(hex(randomblob(16))),?,?,?) ON CONFLICT(id) DO UPDATE SET
          revision=excluded.revision,
          head=CASE WHEN sessions.received_at > excluded.received_at THEN sessions.head ELSE excluded.head END,
          received_at=max(coalesce(sessions.received_at,0),excluded.received_at),
          legacy_head=coalesce(excluded.legacy_head,sessions.legacy_head)`).run(
          id,
          hash,
          receivedAt,
          oldHeads.get(id) ?? null
        )
      }
      return [...heads]
    })
  } finally {
    db.close()
  }
}

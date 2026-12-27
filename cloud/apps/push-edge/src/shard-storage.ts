import type { EdgeDevice } from '@orca-cloud/push-contract/edge-link-messages'
import {
  decodeChanges,
  decodeSnapshot,
  encodeChanges,
  encodeSnapshot,
  splitText
} from './shard-encoding'
import type { ShardChange, ShardState } from './shard-state'

// Commits overwrite a fixed ring of rows, so nothing is ever deleted. Nearly every commit is one row.
export const LOG_SLOTS = 2048
// Under the 8 MB row limit, with room for text that is not ASCII.
const SNAPSHOT_PART_CHARS = 1_500_000

export type StoredDevice = EdgeDevice & { host: string }
export type StoredHost = { host: string; adoptedAt: number }
export type DeviceChange =
  | { put: StoredDevice }
  | { remove: string }
  | { adopt: StoredHost }
  | { forget: string }

// The rows behind one shard's memory. A snapshot holds everything up to its commit number; the log
// holds the commits after it. Phones are long-lived and rarely change, so they have their own rows.
export class ShardStorage {
  private seq = 0
  private snapshotSeq = 0
  rowsWritten = 0

  constructor(private readonly storage: DurableObjectStorage) {
    storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS log (slot INTEGER PRIMARY KEY, seq INTEGER NOT NULL, body TEXT NOT NULL)'
    )
    storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS snapshot (part INTEGER PRIMARY KEY, seq INTEGER NOT NULL, parts INTEGER NOT NULL, body TEXT NOT NULL)'
    )
    storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS hosts (host TEXT PRIMARY KEY, adopted_at INTEGER NOT NULL) WITHOUT ROWID'
    )
    storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID'
    )
  }

  load(state: ShardState): { devices: StoredDevice[]; hosts: StoredHost[] } {
    const { sql } = this.storage
    const parts = sql
      .exec<{ seq: number; parts: number; body: string }>(
        'SELECT seq, parts, body FROM snapshot ORDER BY part'
      )
      .toArray()
    const [first] = parts
    if (first) {
      const body = parts.slice(0, first.parts).map((part) => part.body)
      state.restore(decodeSnapshot(body.join('')))
      this.seq = this.snapshotSeq = first.seq
    }
    for (const row of sql.exec<{ seq: number; body: string }>(
      'SELECT seq, body FROM log WHERE seq > ? ORDER BY seq',
      this.seq
    )) {
      if (row.seq !== this.seq + 1) {
        throw new Error('shard log has a gap')
      }
      for (const change of decodeChanges(row.body)) {
        state.apply(change)
      }
      this.seq = row.seq
    }
    const devices = sql.exec<{ body: string }>('SELECT body FROM devices').toArray()
    const hosts = sql.exec<StoredHost>('SELECT host, adopted_at AS adoptedAt FROM hosts').toArray()
    return { devices: devices.map((row) => JSON.parse(row.body) as StoredDevice), hosts }
  }

  // Throws if any of it fails; the caller must then drop its memory, which already has the changes.
  commit(changes: ShardChange[], devices: DeviceChange[]): void {
    this.storage.transactionSync(() => {
      for (const body of encodeChanges(changes)) {
        const seq = this.seq + 1
        this.run(
          'INSERT OR REPLACE INTO log (slot, seq, body) VALUES (?, ?, ?)',
          seq % LOG_SLOTS,
          seq,
          body
        )
        this.seq = seq
      }
      for (const change of devices) {
        if ('put' in change) {
          this.run(
            'INSERT OR REPLACE INTO devices (id, body) VALUES (?, ?)',
            change.put.registrationId,
            JSON.stringify(change.put)
          )
        } else if ('remove' in change) {
          this.run('DELETE FROM devices WHERE id = ?', change.remove)
        } else if ('adopt' in change) {
          const { host, adoptedAt } = change.adopt
          this.run('INSERT OR REPLACE INTO hosts (host, adopted_at) VALUES (?, ?)', host, adoptedAt)
        } else {
          this.run('DELETE FROM hosts WHERE host = ?', change.forget)
        }
      }
    })
  }

  // Must run before the ring wraps onto a commit the last snapshot does not have.
  get snapshotOverdue(): boolean {
    return this.seq - this.snapshotSeq >= LOG_SLOTS / 2
  }

  // `state` must hold nothing uncommitted.
  snapshot(state: ShardState, now: number): void {
    if (this.seq === this.snapshotSeq) {
      return
    }
    state.forgetOld(now)
    const parts = splitText(encodeSnapshot(state.snapshot()), SNAPSHOT_PART_CHARS)
    this.storage.transactionSync(() => {
      for (const [part, text] of parts.entries()) {
        this.run(
          'INSERT OR REPLACE INTO snapshot (part, seq, parts, body) VALUES (?, ?, ?, ?)',
          part,
          this.seq,
          parts.length,
          text
        )
      }
    })
    this.snapshotSeq = this.seq
  }

  private run(sql: string, ...params: SqlStorageValue[]): void {
    this.rowsWritten += this.storage.sql.exec(sql, ...params).rowsWritten
  }
}

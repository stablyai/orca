import type { EdgeDevice } from '@orca-cloud/push-contract/edge-link-messages'
import {
  SEEN_RETENTION_MS,
  type ShardChange,
  type ShardSnapshot,
  type ShardState
} from './shard-state'

// Commits overwrite a fixed ring of rows, so nothing is ever deleted and each commit is one row.
export const LOG_SLOTS = 2048
// Under the 8 MB row limit, with room for text that is not ASCII.
const SNAPSHOT_PART_CHARS = 1_500_000

export type StoredDevice = EdgeDevice & { host: string }
export type DeviceChange = { put: StoredDevice } | { remove: string }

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
      'CREATE TABLE IF NOT EXISTS seen (hour INTEGER PRIMARY KEY, body BLOB NOT NULL)'
    )
    storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID'
    )
  }

  load(state: ShardState): StoredDevice[] {
    const { sql } = this.storage
    const parts = sql
      .exec<{ seq: number; parts: number; body: string }>(
        'SELECT seq, parts, body FROM snapshot ORDER BY part'
      )
      .toArray()
    const [first] = parts
    if (first) {
      const body = parts.slice(0, first.parts).map((part) => part.body)
      state.restore(JSON.parse(body.join('')) as ShardSnapshot)
      this.seq = this.snapshotSeq = first.seq
    }
    for (const row of sql.exec<{ hour: number; body: ArrayBuffer }>(
      'SELECT hour, body FROM seen'
    )) {
      state.seen.load(row.hour, row.body)
    }
    for (const row of sql.exec<{ seq: number; body: string }>(
      'SELECT seq, body FROM log WHERE seq > ? ORDER BY seq',
      this.seq
    )) {
      if (row.seq !== this.seq + 1) {
        throw new Error('shard log has a gap')
      }
      for (const change of JSON.parse(row.body) as ShardChange[]) {
        state.apply(change)
      }
      this.seq = row.seq
    }
    return sql
      .exec<{ body: string }>('SELECT body FROM devices')
      .toArray()
      .map((row) => JSON.parse(row.body) as StoredDevice)
  }

  // Throws if any of it fails; the caller must then drop its memory, which already has the changes.
  commit(changes: ShardChange[], devices: DeviceChange[]): void {
    this.storage.transactionSync(() => {
      if (changes.length > 0) {
        const seq = this.seq + 1
        this.run(
          'INSERT OR REPLACE INTO log (slot, seq, body) VALUES (?, ?, ?)',
          seq % LOG_SLOTS,
          seq,
          JSON.stringify(changes)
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
        } else {
          this.run('DELETE FROM devices WHERE id = ?', change.remove)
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
    const body = JSON.stringify(state.snapshot())
    const parts = Math.ceil(body.length / SNAPSHOT_PART_CHARS)
    this.storage.transactionSync(() => {
      for (let part = 0; part < parts; part++) {
        const text = body.slice(part * SNAPSHOT_PART_CHARS, (part + 1) * SNAPSHOT_PART_CHARS)
        this.run(
          'INSERT OR REPLACE INTO snapshot (part, seq, parts, body) VALUES (?, ?, ?, ?)',
          part,
          this.seq,
          parts,
          text
        )
      }
      for (const { hour, body: hashes } of state.seen.takeChanged()) {
        this.run('INSERT OR REPLACE INTO seen (hour, body) VALUES (?, ?)', hour, hashes)
      }
      this.run('DELETE FROM seen WHERE hour < ?', state.seen.forgetBefore(now - SEEN_RETENTION_MS))
    })
    this.snapshotSeq = this.seq
  }

  private run(sql: string, ...params: SqlStorageValue[]): void {
    this.rowsWritten += this.storage.sql.exec(sql, ...params).rowsWritten
  }
}

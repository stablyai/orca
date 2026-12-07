import { statfsSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import type Database from '../../../sqlite/sync-database'
import { JOURNAL_SIZE_LIMIT_BYTES } from './journal-database'

/** Synchronous WAL admission and checkpoint work owned by the SQL writer thread. */
export type JournalWalWriterRelief = {
  /** PASSIVE, which returns at once while another connection holds the checkpoint lock. */
  checkpoint(): void
  /** TRUNCATE that never waits on readers; with every frame copied it only shortens the file. */
  truncate(): void
  oversized(): boolean
  pinnedFrames(): number
}

/** Only the SQL writer thread may build this, so its synchronous SQLite and file calls stay off main. */
export function journalWalWriterRelief(
  writer: Database.Database,
  filename: string
): JournalWalWriterRelief {
  // Prepared on first use, inside the owner's error handling, so a failure never blocks opening the store.
  let passive: ReturnType<Database.Database['prepare']> | undefined
  let truncate: ReturnType<Database.Database['prepare']> | undefined
  return {
    checkpoint: () => {
      passive ??= writer.prepare('PRAGMA wal_checkpoint(PASSIVE)')
      passive.get()
    },
    truncate: () => {
      const timeout = Number(writer.pragma('busy_timeout', { simple: true }))
      truncate ??= writer.prepare('PRAGMA wal_checkpoint(TRUNCATE)')
      writer.pragma('busy_timeout = 0')
      try {
        truncate.get()
      } finally {
        writer.pragma(`busy_timeout = ${timeout}`)
      }
    },
    oversized: () => {
      try {
        return statSync(`${filename}-wal`).size > JOURNAL_SIZE_LIMIT_BYTES
      } catch {
        return false
      }
    },
    pinnedFrames: () => {
      try {
        const pageSize = Number(writer.pragma('page_size', { simple: true }))
        const { bavail, bsize } = statfsSync(dirname(filename))
        // Leave space to copy the frames back to the database before the WAL can shrink.
        const frames = Math.floor((bavail * bsize) / 2 / (pageSize + 24))
        return Number.isSafeInteger(frames) && frames > 0 ? frames : 0
      } catch {
        return 0
      }
    }
  }
}

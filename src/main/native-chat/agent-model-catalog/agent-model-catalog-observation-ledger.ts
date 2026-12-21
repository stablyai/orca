import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  acquireOrcadInstanceLock,
  type OrcadInstanceLockHooks
} from '../../orcad/instance-lock/orcad-instance-lock'
import type { OrcadInstanceLock } from '../../orcad/instance-lock/orcad-instance-lock-hold'
import SyncDatabase from '../../sqlite/sync-database'
import type { AgentModelCatalogObservationLedger } from './agent-model-catalog-observation-sequence'

const LEDGER_FILE = 'agent-model-catalog-observation-seq.db'
// Its own lock, shared by the desktop backend and orcad: their instance locks guard different roots.
const OWNER_DIRECTORY = 'agent-model-catalog-observation-owner'
const BUSY_TIMEOUT_MS = 250

/**
 * One row in its own SQLite file, apart from the catalog database whose schema changes rebuild it.
 * SQLite's rollback journal with synchronous=FULL makes a committed reservation survive a crash or
 * power loss on each platform, and a partial or failed write rolls back instead of replacing it.
 */
function openLedger(path: string): SyncDatabase {
  const db = new SyncDatabase(path, { timeout: BUSY_TIMEOUT_MS })
  try {
    db.pragma('journal_mode = DELETE')
    db.exec('PRAGMA synchronous = FULL')
    if (
      String(db.pragma('journal_mode', { simple: true })).toLowerCase() !== 'delete' ||
      Number(db.pragma('synchronous', { simple: true })) !== 2
    ) {
      throw new Error('ledger durability settings were not applied')
    }
    db.exec(
      'CREATE TABLE IF NOT EXISTS ledger(id INTEGER PRIMARY KEY CHECK (id = 1), reserved INTEGER NOT NULL CHECK (reserved >= 0))'
    )
    db.exec('INSERT OR IGNORE INTO ledger(id, reserved) VALUES (1, 0)')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function readReserved(db: SyncDatabase): number | null {
  const reserved = db.prepare('SELECT reserved FROM ledger WHERE id = 1').get()?.reserved
  return typeof reserved === 'number' && Number.isSafeInteger(reserved) && reserved >= 0
    ? reserved
    : null
}

/**
 * Owned by one process at a time and never reset: an unreadable, corrupt or unwritable ledger, or one
 * whose commit failed, issues nothing, so consumers fail closed rather than see a number again.
 */
export function createAgentModelCatalogObservationLedger(
  directory: string,
  lockHooks: OrcadInstanceLockHooks = {}
): AgentModelCatalogObservationLedger & { close: () => void } {
  const path = join(directory, LEDGER_FILE)
  let lost = false
  let lock: OrcadInstanceLock | null = null
  // Taken before the ledger is read and held for the process: a live holder elsewhere means this
  // process never issues. A crashed holder's lock is reclaimed by the lock's own dead-holder check.
  try {
    lock = acquireOrcadInstanceLock(join(directory, OWNER_DIRECTORY), {
      enforcePrivateDataRoot: false,
      ...lockHooks,
      onExclusivityLost: () => {
        lost = true
        lockHooks.onExclusivityLost?.()
      }
    })
  } catch {
    lock = null
  }
  const created = !existsSync(path)
  let db: SyncDatabase | null = null
  if (lock) {
    try {
      db = openLedger(path)
    } catch {
      db = null
    }
  }
  const owns = (): boolean => lock !== null && db !== null && !lost
  return {
    owns,
    created,
    reserved() {
      try {
        return owns() ? readReserved(db!) : null
      } catch {
        return null
      }
    },
    reserve(from, size) {
      if (!owns()) {
        return null
      }
      const ledger = db!
      try {
        ledger.exec('BEGIN IMMEDIATE')
      } catch {
        return null
      }
      try {
        const reserved = readReserved(ledger)
        const start = reserved === null ? null : Math.max(from, reserved + 1)
        const limit = start === null ? null : start + size - 1
        if (start === null || limit === null || !Number.isSafeInteger(limit)) {
          ledger.exec('ROLLBACK')
          return null
        }
        ledger.prepare('UPDATE ledger SET reserved = ? WHERE id = 1').run(limit)
        // Only a completed COMMIT issues; an uncertain one issues nothing and the next call rereads.
        ledger.exec('COMMIT')
        return { start, limit }
      } catch {
        try {
          ledger.exec('ROLLBACK')
        } catch {
          // The transaction already ended; the stored row stays authoritative.
        }
        return null
      }
    },
    close() {
      db?.close()
      db = null
      lock?.release()
      lock = null
    }
  }
}

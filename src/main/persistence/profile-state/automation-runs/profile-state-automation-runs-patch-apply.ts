import { createHash, type Hash } from 'node:crypto'
import type Database from '../../../sqlite/sync-database'
import {
  AUTOMATION_RUNS_ARRAY,
  AUTOMATION_RUNS_DOMAIN,
  PROFILE_STATE_AUTOMATION_RUNS_META_TABLE,
  PROFILE_STATE_AUTOMATION_RUNS_TABLE,
  type AutomationRunIdentity
} from './profile-state-automation-runs-model'
import { compactAutomationRunsDocument } from './profile-state-automation-runs-storage'
import { parseAutomationRunIdentity } from './profile-state-automation-runs-validation'
import type { ValidatedAutomationRunPatchEntry } from './profile-state-automation-runs-patch-codec'
import { isPlainRecord } from '#shared/validation/plain-record'

const LOOKUP_CHUNK_SIZE = 256
const MIN_CHECKPOINT_STRIDE = 64
const MAX_CHECKPOINTS = 256

/** SHA-256 prefix state snapshotted right after emitting the run at `ordinal`, before `,` or `]`. */
export type AutomationRunsHashCheckpoint = {
  readonly ordinal: number
  readonly hash: Hash
}

/** Hashes the runs as the stored JSON array and keeps a checkpoint at every `stride`-th run. */
export class AutomationRunsHashWriter {
  private readonly hash: Hash
  private readonly checkpoints: AutomationRunsHashCheckpoint[]
  private nextOrdinal: number

  /** `reused` are the checkpoints before the first run that changes; writing resumes at the last. */
  constructor(
    private readonly stride: number,
    reused: readonly AutomationRunsHashCheckpoint[] = []
  ) {
    const resumeFrom = reused.at(-1)
    this.hash = resumeFrom ? resumeFrom.hash.copy() : createHash('sha256').update('[')
    this.nextOrdinal = resumeFrom ? resumeFrom.ordinal + 1 : 0
    // The one kept for the last run is usually unaligned, and a larger stride drops more.
    this.checkpoints = reused.filter(({ ordinal }) => this.isAligned(ordinal))
  }

  private isAligned(ordinal: number): boolean {
    return (ordinal + 1) % this.stride === 0
  }

  /** Adds one run and returns its ordinal. */
  add(payload: string): number {
    const ordinal = this.nextOrdinal++
    if (ordinal > 0) {
      this.hash.update(',')
    }
    this.hash.update(payload, 'utf8')
    if (this.isAligned(ordinal)) {
      this.checkpoints.push({ ordinal, hash: this.hash.copy() })
    }
    return ordinal
  }

  finish(): Pick<PreparedAutomationRunsPatch, 'contentHash' | 'rowCount' | 'checkpoints'> {
    const rowCount = this.nextOrdinal
    if (rowCount > 0 && this.checkpoints.at(-1)?.ordinal !== rowCount - 1) {
      this.checkpoints.push({ ordinal: rowCount - 1, hash: this.hash.copy() })
    }
    const contentHash = this.hash.update(']').digest('hex')
    return { contentHash, rowCount, checkpoints: this.checkpoints }
  }
}

export type CommittedAutomationRunsCheckpoints = {
  readonly revision: number
  readonly contentHash: string
  readonly rowCount: number
  readonly checkpoints: readonly AutomationRunsHashCheckpoint[]
}

export type ShiftedRunOrdinal = {
  readonly id: string
  readonly ordinal: number
}

export type UpdatedRunRow = {
  readonly id: string
  readonly ordinal: number
  readonly payload: string
  readonly contentHash: string
}

export type PreparedAutomationRunsPatch = {
  readonly kind: 'patch'
  readonly changed: boolean
  readonly deletes: readonly string[]
  /** Set when one run is deleted without re-append so surviving tail ordinals shift in one SQL UPDATE. */
  readonly singleDeletedOrdinal?: number
  readonly updates: readonly UpdatedRunRow[]
  readonly shiftedOrdinals: readonly ShiftedRunOrdinal[]
  readonly inserts: readonly UpdatedRunRow[]
  readonly contentHash: string
  readonly rowCount: number
  readonly checkpoints: readonly AutomationRunsHashCheckpoint[]
  readonly domainVersion: number
  readonly now?: () => number
}

// Worker-owned prefix SHA-256 checkpoints (no run payloads retained); cleared on idle/rewrite.
let committedCheckpoints = new WeakMap<Database.Database, CommittedAutomationRunsCheckpoints>()

export function takeCommittedAutomationRunsCheckpoints(
  db: Database.Database
): CommittedAutomationRunsCheckpoints | undefined {
  const cached = committedCheckpoints.get(db)
  committedCheckpoints.delete(db)
  return cached
}

export function rememberCommittedAutomationRunsCheckpoints(
  db: Database.Database,
  committed: CommittedAutomationRunsCheckpoints
): void {
  committedCheckpoints.set(db, committed)
}

export function forgetCommittedAutomationRunsCheckpoints(db?: Database.Database): void {
  if (db) {
    committedCheckpoints.delete(db)
  } else {
    committedCheckpoints = new WeakMap()
  }
}

export function lookupRunIdentitiesById(
  db: Database.Database,
  ids: readonly string[]
): Map<string, AutomationRunIdentity> {
  const matched = new Map<string, AutomationRunIdentity>()
  for (let offset = 0; offset < ids.length; offset += LOOKUP_CHUNK_SIZE) {
    const chunk = ids.slice(offset, offset + LOOKUP_CHUNK_SIZE)
    const placeholders = chunk.map(() => '?').join(',')
    const rows = db
      .prepare(
        `SELECT run_id, ordinal, content_hash FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}
         WHERE run_id IN (${placeholders})`
      )
      .all(...chunk)
    for (const row of rows) {
      const parsed = parseAutomationRunIdentity(row)
      matched.set(parsed.id, parsed)
    }
  }
  return matched
}

export function findReusableCheckpointIndex(
  checkpoints: readonly AutomationRunsHashCheckpoint[],
  minAffectedOrdinal: number
): number {
  let low = 0
  let high = checkpoints.length - 1
  let best = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (checkpoints[mid]!.ordinal < minAffectedOrdinal) {
      best = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return best
}

export function checkpointStride(estimatedCount: number): number {
  let stride = MIN_CHECKPOINT_STRIDE
  while (estimatedCount > stride * MAX_CHECKPOINTS) {
    stride *= 2
  }
  return stride
}

export function readAutomationRunsRowCount(db: Database.Database): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}`)
    .get()
  return isPlainRecord(row) && typeof row.count === 'number' ? row.count : 0
}

/** O(log n) index-only bounds check using two scalar subqueries so SQLite searches, never scans. */
export function matchesCachedAutomationRunsOrdinalBounds(
  db: Database.Database,
  rowCount: number
): boolean {
  const row = db
    .prepare(
      `SELECT
        (SELECT MIN(ordinal) FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}) AS minOrdinal,
        (SELECT MAX(ordinal) FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}) AS maxOrdinal`
    )
    .get()
  if (!isPlainRecord(row)) {
    return false
  }
  const minOrdinal = typeof row.minOrdinal === 'number' ? row.minOrdinal : null
  const maxOrdinal = typeof row.maxOrdinal === 'number' ? row.maxOrdinal : null
  return rowCount === 0
    ? minOrdinal === null && maxOrdinal === null
    : minOrdinal === 0 && maxOrdinal === rowCount - 1
}

export function unchangedAutomationRunsPatch(
  contentHash: string,
  rowCount: number,
  checkpoints: readonly AutomationRunsHashCheckpoint[],
  domainVersion: number,
  now: () => number
): PreparedAutomationRunsPatch {
  return {
    kind: 'patch',
    changed: false,
    deletes: [],
    updates: [],
    shiftedOrdinals: [],
    inserts: [],
    contentHash,
    rowCount,
    checkpoints,
    domainVersion,
    now
  }
}

export function buildAppendsOnlyPreparation(
  appends: readonly ValidatedAutomationRunPatchEntry[],
  domainVersion: number,
  now: () => number
): PreparedAutomationRunsPatch {
  const writer = new AutomationRunsHashWriter(checkpointStride(Math.max(appends.length, 1)))
  const inserts = appends.map((entry) => ({ ...entry, ordinal: writer.add(entry.payload) }))
  return {
    kind: 'patch',
    changed: true,
    deletes: [],
    updates: [],
    shiftedOrdinals: [],
    inserts,
    ...writer.finish(),
    domainVersion,
    now
  }
}

export function applyProfileStateAutomationRunsPatch(
  db: Database.Database,
  preparation: PreparedAutomationRunsPatch,
  nextRevision: number,
  now: number
): CommittedAutomationRunsCheckpoints {
  // Delete before insert so same-ID delete+append replaces cleanly without PK conflicts.
  if (preparation.deletes.length > 0) {
    const remove = db.prepare(`DELETE FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} WHERE run_id = ?`)
    for (const id of preparation.deletes) {
      remove.run(id)
    }
  }
  if (preparation.singleDeletedOrdinal !== undefined && preparation.shiftedOrdinals.length > 0) {
    db.prepare(
      `UPDATE ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}
       SET ordinal = ordinal - 1, revision = ?, updated_at = ?
       WHERE ordinal > ?`
    ).run(nextRevision, now, preparation.singleDeletedOrdinal)
  }
  if (preparation.updates.length > 0) {
    const updateRow = db.prepare(
      `UPDATE ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}
       SET ordinal = ?, payload = ?, content_hash = ?, revision = ?, updated_at = ?
       WHERE run_id = ?`
    )
    for (const row of preparation.updates) {
      updateRow.run(row.ordinal, row.payload, row.contentHash, nextRevision, now, row.id)
    }
  }
  if (preparation.singleDeletedOrdinal === undefined && preparation.shiftedOrdinals.length > 0) {
    const updateOrdinal = db.prepare(
      `UPDATE ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}
       SET ordinal = ?, revision = ?, updated_at = ?
       WHERE run_id = ?`
    )
    for (const row of preparation.shiftedOrdinals) {
      updateOrdinal.run(row.ordinal, nextRevision, now, row.id)
    }
  }
  if (preparation.inserts.length > 0) {
    const insertRow = db.prepare(
      `INSERT INTO ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}
       (run_id, ordinal, payload, content_hash, revision, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    for (const row of preparation.inserts) {
      insertRow.run(row.id, row.ordinal, row.payload, row.contentHash, nextRevision, now)
    }
  }
  db.prepare(
    `INSERT INTO ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}
     (domain, presence, domain_version, revision, updated_at, content_hash) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(domain) DO UPDATE SET presence = excluded.presence,
     domain_version = excluded.domain_version, revision = excluded.revision,
     updated_at = excluded.updated_at, content_hash = excluded.content_hash`
  ).run(
    AUTOMATION_RUNS_DOMAIN,
    AUTOMATION_RUNS_ARRAY,
    preparation.domainVersion,
    nextRevision,
    now,
    preparation.contentHash
  )
  compactAutomationRunsDocument(db)
  return {
    revision: nextRevision,
    contentHash: preparation.contentHash,
    rowCount: preparation.rowCount,
    checkpoints: preparation.checkpoints
  }
}

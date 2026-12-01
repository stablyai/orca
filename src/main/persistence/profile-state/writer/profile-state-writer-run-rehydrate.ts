import type Database from '../../../sqlite/sync-database'
import { isRecord } from '../documents/profile-state-document-validation'
import {
  AUTOMATION_RUNS_ARRAY,
  PROFILE_STATE_AUTOMATION_RUNS_TABLE
} from '../automation-runs/profile-state-automation-runs-model'
import type { AutomationRunEntry } from '../automation-runs/profile-state-automation-runs-payload'
import { readCurrentAutomationRunsState } from '../automation-runs/profile-state-automation-runs-storage'
import type { AutomationRunPersistedBase } from './profile-state-writer-protocol'

export type RehydratedAutomationRunSnapshot = {
  payloads: string[]
  entries: AutomationRunEntry[]
}

export function readAutomationRunsPersistedBase(
  db: Database.Database,
  actualRevision: number,
  count: number
): AutomationRunPersistedBase | undefined {
  if (actualRevision === 0) {
    return undefined
  }
  const meta = readCurrentAutomationRunsState(db, actualRevision)
  if (meta.presence !== AUTOMATION_RUNS_ARRAY) {
    return undefined
  }
  return { revision: meta.revision, contentHash: meta.contentHash, count }
}

/** Rehydrate per-run payloads and hashes from SQLite without re-parsing unchanged rows. */
export function rehydrateAutomationRunSnapshotFromSqlite(
  db: Database.Database,
  actualRevision: number,
  expected: AutomationRunPersistedBase
): RehydratedAutomationRunSnapshot | undefined {
  if (actualRevision === 0) {
    return undefined
  }
  const meta = readCurrentAutomationRunsState(db, actualRevision)
  if (
    meta.presence !== AUTOMATION_RUNS_ARRAY ||
    meta.revision !== expected.revision ||
    meta.contentHash !== expected.contentHash
  ) {
    return undefined
  }
  const rows = db
    .prepare(
      `SELECT run_id, ordinal, payload, content_hash
       FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} ORDER BY ordinal`
    )
    .iterate()
  const payloads: string[] = []
  const entries: AutomationRunEntry[] = []
  const ids = new Set<string>()
  let index = 0
  for (const row of rows) {
    if (
      index >= expected.count ||
      !isRecord(row) ||
      typeof row.run_id !== 'string' ||
      row.ordinal !== index ||
      typeof row.payload !== 'string' ||
      typeof row.content_hash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(row.content_hash) ||
      ids.has(row.run_id)
    ) {
      return undefined
    }
    ids.add(row.run_id)
    payloads.push(row.payload)
    entries.push({ id: row.run_id, payload: row.payload, contentHash: row.content_hash })
    index++
  }
  return index === expected.count ? { payloads, entries } : undefined
}

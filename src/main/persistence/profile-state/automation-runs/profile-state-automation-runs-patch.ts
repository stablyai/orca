import { createHash } from 'node:crypto'
import type Database from '../../../sqlite/sync-database'
import { ProfileStateDocumentCorruptionError } from '../documents/profile-state-document-validation'
import {
  AUTOMATION_RUNS_ABSENT,
  AUTOMATION_RUNS_ARRAY,
  AUTOMATION_RUNS_DOCUMENT,
  AUTOMATION_RUNS_DOMAIN,
  AUTOMATION_RUNS_NULL,
  PROFILE_STATE_AUTOMATION_RUNS_TABLE,
  type ProfileStateAutomationRunsPatch
} from './profile-state-automation-runs-model'
import { readCurrentAutomationRunsState } from './profile-state-automation-runs-storage'
import {
  assertNoNormalizedAutomationRuns,
  parseNormalizedAutomationRunRow
} from './profile-state-automation-runs-validation'
import {
  automationRunsPatchFallbackError,
  validateAutomationRunsPatchEntries
} from './profile-state-automation-runs-patch-codec'
import {
  buildAppendsOnlyPreparation,
  checkpointStride,
  findReusableCheckpointIndex,
  forgetCommittedAutomationRunsCheckpoints,
  lookupRunIdentitiesById,
  matchesCachedAutomationRunsOrdinalBounds,
  readAutomationRunsRowCount,
  rememberCommittedAutomationRunsCheckpoints,
  takeCommittedAutomationRunsCheckpoints,
  unchangedAutomationRunsPatch,
  type AutomationRunsHashCheckpoint,
  type PreparedAutomationRunsPatch,
  type ShiftedRunOrdinal,
  type UpdatedRunRow
} from './profile-state-automation-runs-patch-apply'

export {
  PROFILE_STATE_AUTOMATION_RUNS_PATCH_FALLBACK_CODE,
  automationRunsPatchFallbackError,
  isAutomationRunsPatchFallbackError,
  isEmptyProfileStateAutomationRunsPatch,
  isProfileStateAutomationRunsPatch,
  serializeAutomationRunsPatch
} from './profile-state-automation-runs-patch-codec'
export {
  applyProfileStateAutomationRunsPatch,
  forgetCommittedAutomationRunsCheckpoints,
  rememberCommittedAutomationRunsCheckpoints,
  type CommittedAutomationRunsCheckpoints,
  type PreparedAutomationRunsPatch
} from './profile-state-automation-runs-patch-apply'

/**
 * Prepare a per-run-id SQLite patch.
 * Any row read back from SQLite is verified against `current.contentHash` before committing a new
 * aggregate hash, preventing corrupted stored history from being legitimized.
 */
export function prepareProfileStateAutomationRunsPatch(
  db: Database.Database,
  patch: ProfileStateAutomationRunsPatch,
  domainVersion: number,
  now: () => number,
  actualRevision: number
): PreparedAutomationRunsPatch {
  const { deleteSet, updateMap, appends } = validateAutomationRunsPatchEntries(patch)
  const current = readCurrentAutomationRunsState(db, actualRevision)

  if (deleteSet.size === 0 && updateMap.size === 0 && appends.length === 0) {
    return unchangedAutomationRunsPatch(current.contentHash, 0, [], domainVersion, now)
  }

  if (current.presence !== AUTOMATION_RUNS_ARRAY) {
    if (current.presence === AUTOMATION_RUNS_DOCUMENT) {
      const storedDoc = db
        .prepare('SELECT 1 FROM profile_state_documents WHERE domain = ?')
        .get(AUTOMATION_RUNS_DOMAIN)
      if (storedDoc !== undefined) {
        throw automationRunsPatchFallbackError('Automation runs are stored as a complete document')
      }
    } else if (
      current.presence === AUTOMATION_RUNS_ABSENT ||
      current.presence === AUTOMATION_RUNS_NULL
    ) {
      assertNoNormalizedAutomationRuns(db)
    }
    if (deleteSet.size > 0 || updateMap.size > 0) {
      throw automationRunsPatchFallbackError(
        'Automation runs patch references rows that do not exist in normalized storage'
      )
    }
    forgetCommittedAutomationRunsCheckpoints(db)
    return buildAppendsOnlyPreparation(appends, domainVersion, now)
  }

  const lookupIds = [...new Set([...deleteSet, ...updateMap.keys(), ...appends.map((e) => e.id)])]
  const matched = lookupRunIdentitiesById(db, lookupIds)
  for (const id of deleteSet) {
    if (!matched.has(id)) {
      throw automationRunsPatchFallbackError(
        `Automation runs patch delete target is missing: ${id}`
      )
    }
  }
  for (const id of updateMap.keys()) {
    if (!matched.has(id)) {
      throw automationRunsPatchFallbackError(
        `Automation runs patch update target is missing: ${id}`
      )
    }
  }
  for (const entry of appends) {
    if (matched.has(entry.id) && !deleteSet.has(entry.id)) {
      throw automationRunsPatchFallbackError(
        `Automation runs patch append target already exists: ${entry.id}`
      )
    }
  }

  const cached = takeCommittedAutomationRunsCheckpoints(db)
  const isWarm =
    cached !== undefined &&
    cached.revision === current.revision &&
    cached.contentHash === current.contentHash &&
    matchesCachedAutomationRunsOrdinalBounds(db, cached.rowCount)

  if (
    isWarm &&
    deleteSet.size === 0 &&
    appends.length === 0 &&
    [...updateMap.values()].every(
      (entry) => matched.get(entry.id)!.contentHash === entry.contentHash
    )
  ) {
    rememberCommittedAutomationRunsCheckpoints(db, cached)
    return unchangedAutomationRunsPatch(
      current.contentHash,
      cached.rowCount,
      cached.checkpoints,
      domainVersion,
      now
    )
  }

  let minAffectedOrdinal = Infinity
  for (const id of deleteSet) {
    minAffectedOrdinal = Math.min(minAffectedOrdinal, matched.get(id)!.ordinal)
  }
  for (const id of updateMap.keys()) {
    minAffectedOrdinal = Math.min(minAffectedOrdinal, matched.get(id)!.ordinal)
  }
  if (minAffectedOrdinal === Infinity && isWarm) {
    minAffectedOrdinal = cached.rowCount
  }

  const resumeIndex = isWarm
    ? findReusableCheckpointIndex(cached.checkpoints, minAffectedOrdinal)
    : -1
  const resumeFrom = resumeIndex >= 0 ? cached!.checkpoints[resumeIndex] : undefined
  const existingRowCount = isWarm ? cached.rowCount : readAutomationRunsRowCount(db)
  const stride = checkpointStride(Math.max(existingRowCount - deleteSet.size + appends.length, 1))

  const baseHash = resumeFrom ? resumeFrom.hash.copy() : createHash('sha256').update('[')
  const nextHash = resumeFrom ? resumeFrom.hash.copy() : createHash('sha256').update('[')
  // Keep only checkpoints aligned to the current power-of-2 stride so trailing checkpoints drop and growth thins.
  const checkpoints: AutomationRunsHashCheckpoint[] = resumeFrom
    ? cached!.checkpoints
        .slice(0, resumeIndex + 1)
        .filter((checkpoint) => (checkpoint.ordinal + 1) % stride === 0)
    : []

  const startOrdinal = resumeFrom ? resumeFrom.ordinal + 1 : 0
  let expectedInputOrdinal = startOrdinal
  let outputIndex = startOrdinal
  const updates: UpdatedRunRow[] = []
  const shiftedOrdinals: ShiftedRunOrdinal[] = []
  const seenIds = resumeFrom ? undefined : new Set<string>()

  const rows = resumeFrom
    ? db
        .prepare(
          `SELECT run_id, ordinal, payload, content_hash, revision, updated_at
           FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} WHERE ordinal > ? ORDER BY ordinal`
        )
        .iterate(resumeFrom.ordinal)
    : db
        .prepare(
          `SELECT run_id, ordinal, payload, content_hash, revision, updated_at
           FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE} ORDER BY ordinal`
        )
        .iterate()

  for (const row of rows) {
    const parsed = parseNormalizedAutomationRunRow(row)
    if (parsed.ordinal !== expectedInputOrdinal || seenIds?.has(parsed.id)) {
      throw new ProfileStateDocumentCorruptionError(
        'Normalized automationRuns ordering is corrupt',
        AUTOMATION_RUNS_DOMAIN
      )
    }
    if (
      parsed.revision > current.revision ||
      (parsed.revision === current.revision && parsed.updatedAt !== current.updatedAt)
    ) {
      throw new ProfileStateDocumentCorruptionError(
        'Normalized automationRuns row metadata is inconsistent',
        AUTOMATION_RUNS_DOMAIN
      )
    }
    seenIds?.add(parsed.id)
    if (expectedInputOrdinal > 0) {
      baseHash.update(',')
    }
    baseHash.update(parsed.payload, 'utf8')
    expectedInputOrdinal++

    if (deleteSet.has(parsed.id)) {
      continue
    }

    const updated = updateMap.get(parsed.id)
    const payload = updated ? updated.payload : parsed.payload
    const contentHash = updated ? updated.contentHash : parsed.contentHash
    if (outputIndex > 0) {
      nextHash.update(',')
    }
    nextHash.update(payload, 'utf8')

    if (updated && contentHash !== parsed.contentHash) {
      updates.push({ id: parsed.id, ordinal: outputIndex, payload, contentHash })
    } else if (outputIndex !== parsed.ordinal) {
      shiftedOrdinals.push({ id: parsed.id, ordinal: outputIndex })
    }

    if ((outputIndex + 1) % stride === 0) {
      checkpoints.push({ ordinal: outputIndex, hash: nextHash.copy() })
    }
    outputIndex++
  }

  if (expectedInputOrdinal !== existingRowCount) {
    throw new ProfileStateDocumentCorruptionError(
      'Normalized automationRuns ordering is corrupt',
      AUTOMATION_RUNS_DOMAIN
    )
  }
  if (baseHash.update(']').digest('hex') !== current.contentHash) {
    throw new ProfileStateDocumentCorruptionError(
      'Normalized automationRuns aggregate hash mismatch',
      AUTOMATION_RUNS_DOMAIN
    )
  }

  const deletesToApply = new Set(deleteSet)
  const inserts: UpdatedRunRow[] = []
  for (const entry of appends) {
    if (outputIndex > 0) {
      nextHash.update(',')
    }
    nextHash.update(entry.payload, 'utf8')
    const existingDeleted = deleteSet.has(entry.id) ? matched.get(entry.id) : undefined
    if (
      existingDeleted !== undefined &&
      existingDeleted.ordinal === outputIndex &&
      existingDeleted.contentHash === entry.contentHash
    ) {
      // Identical delete+reappend at the same ordinal leaves the row and its metadata untouched.
      deletesToApply.delete(entry.id)
    } else if (existingDeleted !== undefined) {
      deletesToApply.delete(entry.id)
      updates.push({
        id: entry.id,
        ordinal: outputIndex,
        payload: entry.payload,
        contentHash: entry.contentHash
      })
    } else {
      inserts.push({
        id: entry.id,
        ordinal: outputIndex,
        payload: entry.payload,
        contentHash: entry.contentHash
      })
    }
    if ((outputIndex + 1) % stride === 0) {
      checkpoints.push({ ordinal: outputIndex, hash: nextHash.copy() })
    }
    outputIndex++
  }

  if (outputIndex > 0 && checkpoints.at(-1)?.ordinal !== outputIndex - 1) {
    checkpoints.push({ ordinal: outputIndex - 1, hash: nextHash.copy() })
  }

  const finalContentHash = nextHash.update(']').digest('hex')
  const changed =
    deletesToApply.size > 0 ||
    updates.length > 0 ||
    shiftedOrdinals.length > 0 ||
    inserts.length > 0 ||
    finalContentHash !== current.contentHash

  if (!changed) {
    rememberCommittedAutomationRunsCheckpoints(db, {
      revision: current.revision,
      contentHash: current.contentHash,
      rowCount: outputIndex,
      checkpoints
    })
  }

  return {
    kind: 'patch',
    changed,
    deletes: [...deletesToApply],
    ...(deleteSet.size === 1 && deletesToApply.size === 1
      ? { singleDeletedOrdinal: matched.get([...deletesToApply][0]!)?.ordinal }
      : {}),
    updates,
    shiftedOrdinals,
    inserts,
    contentHash: finalContentHash,
    rowCount: outputIndex,
    checkpoints,
    domainVersion,
    now
  }
}

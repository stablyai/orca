import { createHash } from 'node:crypto'
import type Database from '../../../sqlite/sync-database'
import { ProfileStateDocumentCorruptionError } from '../documents/profile-state-document-validation'
import {
  AUTOMATION_RUNS_ARRAY,
  AUTOMATION_RUNS_DOCUMENT,
  AUTOMATION_RUNS_DOMAIN,
  PROFILE_STATE_AUTOMATION_RUNS_TABLE,
  type AutomationRunIdentity,
  type AutomationRunsMeta,
  type AutomationRunsPresence,
  type NormalizedAutomationRunRow,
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
  AutomationRunsHashWriter,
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
  type CommittedAutomationRunsCheckpoints,
  type PreparedAutomationRunsPatch,
  type ShiftedRunOrdinal,
  type UpdatedRunRow
} from './profile-state-automation-runs-patch-apply'

export {
  applyProfileStateAutomationRunsPatch,
  forgetCommittedAutomationRunsCheckpoints,
  rememberCommittedAutomationRunsCheckpoints
} from './profile-state-automation-runs-patch-apply'

type ValidatedPatch = ReturnType<typeof validateAutomationRunsPatchEntries>

function corruptRunsError(reason: string): ProfileStateDocumentCorruptionError {
  return new ProfileStateDocumentCorruptionError(
    `Normalized automationRuns ${reason}`,
    AUTOMATION_RUNS_DOMAIN
  )
}

/** Only appends fit, and only when no complete document is stored; the rest needs a full rewrite. */
function assertPatchFitsEmptyStorage(
  db: Database.Database,
  presence: AutomationRunsPresence,
  { deleteSet, updateMap }: ValidatedPatch
): void {
  if (presence === AUTOMATION_RUNS_DOCUMENT) {
    const storedDoc = db
      .prepare('SELECT 1 FROM profile_state_documents WHERE domain = ?')
      .get(AUTOMATION_RUNS_DOMAIN)
    if (storedDoc !== undefined) {
      throw automationRunsPatchFallbackError('Automation runs are stored as a complete document')
    }
  } else {
    assertNoNormalizedAutomationRuns(db)
  }
  if (deleteSet.size > 0 || updateMap.size > 0) {
    throw automationRunsPatchFallbackError(
      'Automation runs patch references rows that do not exist in normalized storage'
    )
  }
}

/** The stored rows the patch names. Throws when a target is missing or an append already exists. */
function matchPatchTargets(
  db: Database.Database,
  { deleteSet, updateMap, appends }: ValidatedPatch
): Map<string, AutomationRunIdentity> {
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
  for (const { id } of appends) {
    if (matched.has(id) && !deleteSet.has(id)) {
      throw automationRunsPatchFallbackError(
        `Automation runs patch append target already exists: ${id}`
      )
    }
  }
  return matched
}

/** Empties the cache and returns its checkpoints if they still describe the stored rows. */
function takeValidCheckpoints(
  db: Database.Database,
  current: AutomationRunsMeta
): CommittedAutomationRunsCheckpoints | undefined {
  const cached = takeCommittedAutomationRunsCheckpoints(db)
  return cached !== undefined &&
    cached.revision === current.revision &&
    cached.contentHash === current.contentHash &&
    matchesCachedAutomationRunsOrdinalBounds(db, cached.rowCount)
    ? cached
    : undefined
}

function checkpointsBeforeFirstChange(
  checkpoints: readonly AutomationRunsHashCheckpoint[],
  { deleteSet, updateMap }: ValidatedPatch,
  matched: ReadonlyMap<string, AutomationRunIdentity>
): readonly AutomationRunsHashCheckpoint[] {
  let firstChanged = Infinity
  for (const id of [...deleteSet, ...updateMap.keys()]) {
    firstChanged = Math.min(firstChanged, matched.get(id)!.ordinal)
  }
  return checkpoints.slice(0, findReusableCheckpointIndex(checkpoints, firstChanged) + 1)
}

/** The stored rows after `resumeFrom`. Read to the end before trusting any: the hash check comes last. */
function* readVerifiedRows(
  db: Database.Database,
  current: AutomationRunsMeta,
  rowCount: number,
  resumeFrom: AutomationRunsHashCheckpoint | undefined
): Generator<NormalizedAutomationRunRow> {
  const hash = resumeFrom ? resumeFrom.hash.copy() : createHash('sha256').update('[')
  let expectedOrdinal = resumeFrom ? resumeFrom.ordinal + 1 : 0
  const seenIds = resumeFrom ? undefined : new Set<string>()
  const select = `SELECT run_id, ordinal, payload, content_hash, revision, updated_at
           FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}`
  const rows = resumeFrom
    ? db.prepare(`${select} WHERE ordinal > ? ORDER BY ordinal`).iterate(resumeFrom.ordinal)
    : db.prepare(`${select} ORDER BY ordinal`).iterate()

  for (const row of rows) {
    const parsed = parseNormalizedAutomationRunRow(row)
    if (parsed.ordinal !== expectedOrdinal || seenIds?.has(parsed.id)) {
      throw corruptRunsError('ordering is corrupt')
    }
    if (
      parsed.revision > current.revision ||
      (parsed.revision === current.revision && parsed.updatedAt !== current.updatedAt)
    ) {
      throw corruptRunsError('row metadata is inconsistent')
    }
    seenIds?.add(parsed.id)
    if (expectedOrdinal > 0) {
      hash.update(',')
    }
    hash.update(parsed.payload, 'utf8')
    expectedOrdinal++
    yield parsed
  }

  if (expectedOrdinal !== rowCount) {
    throw corruptRunsError('ordering is corrupt')
  }
  if (hash.update(']').digest('hex') !== current.contentHash) {
    throw corruptRunsError('aggregate hash mismatch')
  }
}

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
  const validated = validateAutomationRunsPatchEntries(patch)
  const { deleteSet, updateMap, appends } = validated
  const current = readCurrentAutomationRunsState(db, actualRevision)

  if (deleteSet.size === 0 && updateMap.size === 0 && appends.length === 0) {
    return unchangedAutomationRunsPatch(current.contentHash, 0, [], domainVersion, now)
  }
  if (current.presence !== AUTOMATION_RUNS_ARRAY) {
    assertPatchFitsEmptyStorage(db, current.presence, validated)
    forgetCommittedAutomationRunsCheckpoints(db)
    return buildAppendsOnlyPreparation(appends, domainVersion, now)
  }

  const matched = matchPatchTargets(db, validated)
  const cached = takeValidCheckpoints(db, current)
  const rewritesSameContent =
    deleteSet.size === 0 &&
    appends.length === 0 &&
    [...updateMap.values()].every(
      (entry) => matched.get(entry.id)!.contentHash === entry.contentHash
    )
  if (cached && rewritesSameContent) {
    rememberCommittedAutomationRunsCheckpoints(db, cached)
    return unchangedAutomationRunsPatch(
      current.contentHash,
      cached.rowCount,
      cached.checkpoints,
      domainVersion,
      now
    )
  }

  const reused = cached ? checkpointsBeforeFirstChange(cached.checkpoints, validated, matched) : []
  const storedRowCount = cached ? cached.rowCount : readAutomationRunsRowCount(db)
  const nextRowCount = storedRowCount - deleteSet.size + appends.length
  const writer = new AutomationRunsHashWriter(checkpointStride(Math.max(nextRowCount, 1)), reused)

  const updates: UpdatedRunRow[] = []
  const shiftedOrdinals: ShiftedRunOrdinal[] = []
  for (const stored of readVerifiedRows(db, current, storedRowCount, reused.at(-1))) {
    if (deleteSet.has(stored.id)) {
      continue
    }
    const { id, payload, contentHash } = updateMap.get(stored.id) ?? stored
    const ordinal = writer.add(payload)
    if (contentHash !== stored.contentHash) {
      updates.push({ id, ordinal, payload, contentHash })
    } else if (ordinal !== stored.ordinal) {
      shiftedOrdinals.push({ id, ordinal })
    }
  }

  const deletesToApply = new Set(deleteSet)
  const inserts: UpdatedRunRow[] = []
  for (const entry of appends) {
    const row = { ...entry, ordinal: writer.add(entry.payload) }
    if (!deleteSet.has(entry.id)) {
      inserts.push(row)
      continue
    }
    // Deleted and added again: keep its row, and leave it alone when nothing about it changed.
    deletesToApply.delete(entry.id)
    const stored = matched.get(entry.id)!
    if (stored.ordinal !== row.ordinal || stored.contentHash !== row.contentHash) {
      updates.push(row)
    }
  }

  const next = writer.finish()
  const changed =
    deletesToApply.size > 0 ||
    updates.length > 0 ||
    shiftedOrdinals.length > 0 ||
    inserts.length > 0 ||
    next.contentHash !== current.contentHash
  if (!changed) {
    rememberCommittedAutomationRunsCheckpoints(db, {
      revision: current.revision,
      contentHash: current.contentHash,
      rowCount: next.rowCount,
      checkpoints: next.checkpoints
    })
  }

  const [deletedId] = deletesToApply
  return {
    kind: 'patch',
    changed,
    deletes: [...deletesToApply],
    ...(deleteSet.size === 1 && deletedId !== undefined
      ? { singleDeletedOrdinal: matched.get(deletedId)?.ordinal }
      : {}),
    updates,
    shiftedOrdinals,
    inserts,
    ...next,
    domainVersion,
    now
  }
}

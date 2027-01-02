import type Database from '../../../sqlite/sync-database'
import {
  PROFILE_STATE_META_REVISION,
  PROFILE_STATE_DOCUMENT_PARTS_META_TABLE
} from './profile-state-database-schema'
import {
  PROFILE_STATE_AUTOMATION_RUNS_META_TABLE,
  PROFILE_STATE_AUTOMATION_RUNS_TABLE
} from '../automation-runs/profile-state-automation-runs-model'
import { ProfileStateDocumentCorruptionError } from '../documents/profile-state-document-validation'
import { hasProfileStateDocumentPartsTables } from '../document-parts/profile-state-document-parts'
import { isPlainRecord } from '#shared/validation/plain-record'

export function readProfileStateRevision(db: Database.Database): number {
  const row = db
    .prepare('SELECT value FROM profile_state_meta WHERE key = ?')
    .get(PROFILE_STATE_META_REVISION)
  if (!isPlainRecord(row) || typeof row.value !== 'string') {
    return 0
  }
  const revision = Number(row.value)
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new ProfileStateDocumentCorruptionError('Profile state revision is invalid')
  }
  return revision
}

/** Recovery admission must see every valid counter before any payload failure can hide one. */
export function assertProfileStateRepairRevision(db: Database.Database, revision: number): void {
  const ahead = db
    .prepare(
      `SELECT 1 FROM (
        SELECT revision FROM profile_state_documents
        UNION ALL SELECT revision FROM ${PROFILE_STATE_AUTOMATION_RUNS_TABLE}
        UNION ALL SELECT revision FROM ${PROFILE_STATE_AUTOMATION_RUNS_META_TABLE}${
          hasProfileStateDocumentPartsTables(db)
            ? `
        UNION ALL SELECT revision FROM ${PROFILE_STATE_DOCUMENT_PARTS_META_TABLE}`
            : ''
        }
      ) WHERE typeof(revision) IN ('integer', 'real')
        AND revision BETWEEN 1 AND ? AND revision = CAST(revision AS INTEGER)
        AND revision > ? LIMIT 1`
    )
    .get(Number.MAX_SAFE_INTEGER, revision)
  if (ahead !== undefined) {
    throw new ProfileStateDocumentCorruptionError('Profile state rows exceed the profile revision')
  }
}

/** Unchanged domains may lag the profile revision, but cannot lead it. */
export function assertProfileStateDocumentRevision(
  revision: number,
  profileRevision: number,
  domain: string
): void {
  if (revision > profileRevision) {
    throw new ProfileStateDocumentCorruptionError(
      `Profile state document revision ${revision} exceeds profile revision ${profileRevision}`,
      domain,
      revision,
      profileRevision
    )
  }
}

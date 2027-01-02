import { storageCapacityErrorCode } from '#shared/errors/storage-capacity-error'
import type { ProfileSaveStuckReason } from '#shared/telemetry/schemas/telemetry-app-event-schemas'
import {
  isSqliteCorruptionCode,
  isSqliteReadOnly,
  isTransientSqliteContention,
  sqliteErrcode
} from '../../../sqlite/sqlite-read-failure'
import { track } from '../../../telemetry/client'
import { encodeProfileStateWriterError } from '../../profile-state/writer/profile-state-writer-errors'
import { PROFILE_STATE_WRITER_SLOW_WARNING_MS } from '../../profile-state/writer/profile-state-writer-slow-warning'
import type { StoreRuntimeState } from '../store-runtime-state'

const SQLITE_FULL = 13

export function classifyProfileSaveStuckReason(error: unknown): ProfileSaveStuckReason {
  const data = encodeProfileStateWriterError(error)
  if (data.code === 'corrupt-document') {
    return 'corrupt_document'
  }
  if (data.code === 'profile-state-revision-conflict') {
    return 'revision_conflict'
  }
  const sqliteCode =
    data.sqliteCode ??
    data.cause?.errcode ??
    (error instanceof Error ? sqliteErrcode(error.cause) : null)
  const sqliteProbe = sqliteCode === null ? null : { errcode: sqliteCode }
  if (
    storageCapacityErrorCode(error) !== null ||
    (sqliteCode !== null && (sqliteCode & 0xff) === SQLITE_FULL)
  ) {
    return 'disk_full'
  }
  if (
    data.code === 'profile-state-writer-busy' ||
    isTransientSqliteContention(sqliteProbe) ||
    isTransientSqliteContention(error)
  ) {
    return 'busy'
  }
  if (
    isSqliteReadOnly(sqliteProbe) ||
    data.cause?.code === 'EROFS' ||
    (error instanceof Error && 'code' in error && error.code === 'EROFS')
  ) {
    return 'read_only'
  }
  if (isSqliteCorruptionCode(sqliteProbe)) {
    return 'sqlite_damaged'
  }
  return 'write_failed'
}

export function reportProfileSaveStuck(reason: ProfileSaveStuckReason): void {
  try {
    track('profile_save_stuck', { reason })
  } catch {
    // Reporting must never interfere with save error handling.
  }
}

export function noteProfileSaveFailure(
  runtime: Pick<StoreRuntimeState, 'admission' | 'changes'>,
  error: unknown
): void {
  if (
    !runtime.admission.isClosed &&
    runtime.changes.recordSaveFailure(performance.now(), PROFILE_STATE_WRITER_SLOW_WARNING_MS)
  ) {
    reportProfileSaveStuck(classifyProfileSaveStuckReason(error))
  }
}

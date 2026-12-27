import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { storageCapacityErrorCode } from '../../../../shared/errors/storage-capacity-error'
import {
  ProfileStateDocumentCorruptionError,
  ProfileStateRevisionConflictError
} from '../documents/profile-state-document-validation'
import { ProfileStateDatabaseOpenError } from '../database/profile-state-database-errors'
import { ProfileStateIndeterminateWriteError } from '../database/profile-state-write-transaction'
import { ProfileStateReadRollbackError } from '../database/profile-state-read-snapshot'
import type {
  ProfileStateWriterErrorData,
  ProfileStateWriterFailureOutcome
} from './profile-state-writer-protocol'

export class ProfileStateWriterError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly outcome: ProfileStateWriterFailureOutcome,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'ProfileStateWriterError'
  }
}

export function closedProfileStateWriterError(): ProfileStateWriterError {
  return new ProfileStateWriterError(
    'profile-state-writer-closed',
    'Profile state writer is closing',
    'known-failure'
  )
}

const MISSING_WORKER_BUNDLE_CODES = new Set([
  'ENOENT',
  'ENOTDIR',
  'MODULE_NOT_FOUND',
  'ERR_MODULE_NOT_FOUND',
  'ERR_WORKER_PATH'
])

/** True only when spawning the writer worker failed during init because its script disappeared on disk (e.g. app.asar replaced). */
export function isMissingWorkerBundleError(error: unknown): boolean {
  if (
    !(error instanceof ProfileStateWriterError) ||
    error.outcome !== 'known-failure' ||
    (error.code !== 'profile-state-writer-exit' &&
      error.code !== 'profile-state-writer-unavailable')
  ) {
    return false
  }
  let current: unknown = error.cause
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (
      typeof current === 'object' &&
      'code' in current &&
      typeof current.code === 'string' &&
      MISSING_WORKER_BUNDLE_CODES.has(current.code)
    ) {
      return true
    }
    current = current instanceof Error ? current.cause : undefined
  }
  return false
}

export function profileStateWriterFailureOutcome(error: unknown): ProfileStateWriterFailureOutcome {
  if (
    error instanceof ProfileStateIndeterminateWriteError ||
    error instanceof ProfileStateReadRollbackError
  ) {
    return 'indeterminate'
  }
  if (error instanceof ProfileStateWriterError) {
    return error.outcome
  }
  if (error instanceof Error && error.cause !== undefined) {
    return profileStateWriterFailureOutcome(error.cause)
  }
  return 'known-failure'
}

export function encodeProfileStateWriterError(
  error: unknown,
  forceIndeterminate = false
): ProfileStateWriterErrorData {
  const outcome = forceIndeterminate ? 'indeterminate' : profileStateWriterFailureOutcome(error)
  if (error instanceof ProfileStateRevisionConflictError) {
    return {
      code: error.code,
      message: error.message,
      outcome,
      expectedRevision: error.expectedRevision,
      actualRevision: error.actualRevision
    }
  }
  if (error instanceof ProfileStateDocumentCorruptionError) {
    return { code: error.code, message: error.message, outcome, domain: error.domain }
  }
  if (error instanceof ProfileStateDatabaseOpenError) {
    const cause = encodeOpenErrorCause(error.cause)
    return { code: error.code, message: error.message, outcome, ...(cause ? { cause } : {}) }
  }
  if (
    error instanceof ProfileStateWriterError ||
    error instanceof ProfileStateIndeterminateWriteError ||
    error instanceof ProfileStateReadRollbackError
  ) {
    return { code: error.code, message: error.message, outcome }
  }
  return {
    code: storageCapacityErrorCode(error) ?? 'profile-state-write-failed',
    message: 'Profile state persistence failed',
    outcome
  }
}

export function decodeProfileStateWriterError(data: ProfileStateWriterErrorData): Error {
  if (data.outcome === 'known-failure') {
    if (
      data.code === 'profile-state-revision-conflict' &&
      data.expectedRevision !== undefined &&
      data.actualRevision !== undefined
    ) {
      return new ProfileStateRevisionConflictError(data.expectedRevision, data.actualRevision)
    }
    if (data.code === 'corrupt-document') {
      return new ProfileStateDocumentCorruptionError(data.message, data.domain ?? null)
    }
    if (
      data.code === 'unreadable' ||
      data.code === 'identity-mismatch' ||
      data.code === 'invalid-profile-id' ||
      data.code === 'wal-shm-unsupported'
    ) {
      return new ProfileStateDatabaseOpenError(
        data.code,
        data.message,
        data.cause ? Object.assign(new Error(data.cause.message), data.cause) : undefined
      )
    }
  }
  return new ProfileStateWriterError(data.code, data.message, data.outcome)
}

// Preserve SQLite causes to distinguish lock races from damage (#27333); these messages exclude user data.
function encodeOpenErrorCause(cause: unknown): ProfileStateWriterErrorData['cause'] {
  if (!(cause instanceof Error)) {
    return undefined
  }
  const code = 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined
  // Extended SQLite codes distinguish causes such as SQLITE_BUSY_RECOVERY.
  const errcode =
    'errcode' in cause && typeof cause.errcode === 'number' ? cause.errcode : undefined
  return {
    message: sliceAtCodeUnitLimit(cause.message, 500),
    ...(code ? { code } : {}),
    ...(errcode !== undefined ? { errcode } : {})
  }
}

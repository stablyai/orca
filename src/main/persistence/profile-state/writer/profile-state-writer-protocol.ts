import type { ProfileStateDomainReplacement } from '../../loading-store/profile-writing/profile-state-authority'
import { isRecord } from '../documents/profile-state-document-validation'
import type { ProfileStateDomainPatch } from '../documents/profile-state-domain-patches'

export type ProfileStateWriterInitialization = {
  databasePath: string
  profileId: string
  revision: number
}

export type ProfileStateWriterCommand =
  | { command: 'write-state'; payload: Uint8Array }
  | {
      command: 'write-complete'
      replacements: readonly ProfileStateDomainReplacement[]
      /** Patched domains are kept, not deleted as omitted; validated when applied. */
      patches?: readonly ProfileStateDomainPatch[]
    }
  | {
      command: 'write-domains'
      replacements: readonly ProfileStateDomainReplacement[]
      /** Validated by the writer when it applies them. */
      patches?: readonly ProfileStateDomainPatch[]
    }
  | {
      command: 'write-automation'
      replacements: readonly ProfileStateDomainReplacement[]
      /** Every run's JSON; otherwise `runDelta` against the history the writer last committed. */
      runPayloads?: readonly string[]
      runDelta?: AutomationRunDelta
      /** Names this history so the next write can send only the runs that changed. */
      runSnapshot?: number
      /** Validated by the writer when it applies them. */
      patches?: readonly ProfileStateDomainPatch[]
    }
  | { command: 'assert-revision' }
  /** Only a graceful shutdown refreshes the downgrade copy; maintenance and quarantine must not write. */
  | { command: 'close'; refreshLegacyDocuments?: boolean }
  | { command: 'export-json' | 'export-latest'; targetPath: string }

/** A new run's JSON, or `[start, count]` runs kept in order from the base history. */
export type AutomationRunSegment = string | readonly [start: number, count: number]
/** Identifies the committed per-run history in SQLite so a cold/post-idle worker can rehydrate it. */
export type AutomationRunPersistedBase = {
  revision: number
  contentHash: string
  count: number
}
/** The writer lacks the base history a `runDelta` names; nothing was written. */
export const AUTOMATION_RUN_SNAPSHOT_MISS = 'profile-state-writer-run-snapshot'
export type AutomationRunDelta = {
  base?: number
  persistedBase?: AutomationRunPersistedBase
  segments: readonly AutomationRunSegment[]
}

export type ProfileStateWriterRequest = ProfileStateWriterCommand & { id: number }
export type ProfileStateWriterFailureOutcome = 'known-failure' | 'indeterminate'
export type ProfileStateWriterErrorData = {
  code: string
  message: string
  outcome: ProfileStateWriterFailureOutcome
  expectedRevision?: number
  actualRevision?: number
  domain?: string | null
  /** Preserve SQLite causes that the outer open-error class cannot identify. */
  cause?: { code?: string; errcode?: number; message: string }
}
export type ProfileStateWriterResponse =
  | {
      id: number
      ok: true
      revision: number
      exportedRevision?: number | null
      automationRunsBase?: AutomationRunPersistedBase
    }
  | { id: number; ok: false; error: ProfileStateWriterErrorData }

export function isProfileStateRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function isProfileStateWriterInitialization(
  value: unknown
): value is ProfileStateWriterInitialization {
  return (
    isRecord(value) &&
    typeof value.databasePath === 'string' &&
    value.databasePath.length > 0 &&
    typeof value.profileId === 'string' &&
    value.profileId.length > 0 &&
    isProfileStateRevision(value.revision)
  )
}

function isReplacement(value: unknown): value is ProfileStateDomainReplacement {
  return (
    isRecord(value) &&
    typeof value.domain === 'string' &&
    value.domain.length > 0 &&
    (typeof value.payload === 'string' || value.payload === null)
  )
}

export function isProfileStateWriterRequest(value: unknown): value is ProfileStateWriterRequest {
  if (!isRecord(value) || !isProfileStateRevision(value.id) || value.id === 0) {
    return false
  }
  switch (value.command) {
    case 'write-state':
      return value.payload instanceof Uint8Array
    case 'assert-revision':
      return true
    case 'close':
      return (
        value.refreshLegacyDocuments === undefined ||
        typeof value.refreshLegacyDocuments === 'boolean'
      )
    case 'export-json':
    case 'export-latest':
      return typeof value.targetPath === 'string' && value.targetPath.length > 0
    case 'write-complete':
    case 'write-domains':
      return (
        Array.isArray(value.replacements) &&
        value.replacements.every(isReplacement) &&
        (value.patches === undefined || Array.isArray(value.patches))
      )
    case 'write-automation':
      return (
        Array.isArray(value.replacements) &&
        value.replacements.every(isReplacement) &&
        (Array.isArray(value.runPayloads)
          ? value.runDelta === undefined &&
            value.runPayloads.every((payload: unknown) => typeof payload === 'string')
          : value.runPayloads === undefined && isAutomationRunDelta(value.runDelta)) &&
        (value.runSnapshot === undefined || isProfileStateRevision(value.runSnapshot)) &&
        (value.patches === undefined || Array.isArray(value.patches))
      )
    default:
      return false
  }
}

function isAutomationRunPersistedBase(value: unknown): value is AutomationRunPersistedBase {
  return (
    isRecord(value) &&
    isProfileStateRevision(value.revision) &&
    value.revision >= 1 &&
    typeof value.contentHash === 'string' &&
    /^[a-f0-9]{64}$/.test(value.contentHash) &&
    isProfileStateRevision(value.count)
  )
}

function isAutomationRunDelta(value: unknown): value is AutomationRunDelta {
  return (
    isRecord(value) &&
    (value.base !== undefined || value.persistedBase !== undefined) &&
    (value.base === undefined || isProfileStateRevision(value.base)) &&
    (value.persistedBase === undefined || isAutomationRunPersistedBase(value.persistedBase)) &&
    Array.isArray(value.segments) &&
    value.segments.every(
      (segment: unknown) =>
        typeof segment === 'string' ||
        (Array.isArray(segment) &&
          segment.length === 2 &&
          isProfileStateRevision(segment[0]) &&
          isProfileStateRevision(segment[1]))
    )
  )
}

function isErrorData(value: unknown): value is ProfileStateWriterErrorData {
  return (
    isRecord(value) &&
    typeof value.code === 'string' &&
    typeof value.message === 'string' &&
    (value.outcome === 'known-failure' || value.outcome === 'indeterminate') &&
    (value.expectedRevision === undefined || isProfileStateRevision(value.expectedRevision)) &&
    (value.actualRevision === undefined || isProfileStateRevision(value.actualRevision)) &&
    (value.domain === undefined || value.domain === null || typeof value.domain === 'string') &&
    (value.cause === undefined || isErrorCauseData(value.cause))
  )
}

function isErrorCauseData(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.message === 'string' &&
    (value.code === undefined || typeof value.code === 'string') &&
    (value.errcode === undefined || typeof value.errcode === 'number')
  )
}

export function isProfileStateWriterResponse(value: unknown): value is ProfileStateWriterResponse {
  if (!isRecord(value) || !isProfileStateRevision(value.id)) {
    return false
  }
  return value.ok === true
    ? isProfileStateRevision(value.revision) &&
        (value.exportedRevision === undefined ||
          value.exportedRevision === null ||
          isProfileStateRevision(value.exportedRevision)) &&
        (value.automationRunsBase === undefined ||
          isAutomationRunPersistedBase(value.automationRunsBase))
    : value.ok === false && isErrorData(value.error)
}

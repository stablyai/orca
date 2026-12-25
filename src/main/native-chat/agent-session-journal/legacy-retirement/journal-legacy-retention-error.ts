import type { z } from 'zod'
import {
  LEGACY_JOURNAL_RETIREMENT_REASONS,
  legacyJournalDeleteFailureSchema
} from '../../../../shared/telemetry/schemas/telemetry-legacy-journal-retirement-schema'
import { isSqliteCorruption, isSqliteStorageFailure } from '../../../sqlite/sqlite-read-failure'
import type {
  LegacyJournalRetirementEvent,
  LegacyJournalRetirementOutcome
} from './journal-legacy-retirement-outcome'
import type { LegacyProofCounts } from './journal-legacy-retirement-state'

/** Shared with telemetry, which reports a refusal by this reason alone. */
export const LEGACY_SOURCE_REFUSALS = LEGACY_JOURNAL_RETIREMENT_REASONS
export type LegacySourceRefusalReason = (typeof LEGACY_SOURCE_REFUSALS)[number]

/** Only proven frozen-source facts can survive a database owner. */
export class JournalLegacyRetentionError extends Error {
  constructor(
    message: string,
    readonly reason?: LegacySourceRefusalReason,
    /** Which shapes builds left behind the inventory saw; set only by inventory refusals. */
    readonly artifact?: LegacySourceArtifact
  ) {
    super(message)
  }
}

/**
 * Shapes builds left behind that the inventory saw, named so a refusal can be counted by them: an
 * hourly build of 2026-10-05/06 added queued_messages.source_json, and v1.4.219 kept Stop pauses in
 * queued_message_pauses.
 */
export const LEGACY_SOURCE_ARTIFACTS = ['none', 'source_json', 'pause_table', 'both'] as const
export type LegacySourceArtifact = (typeof LEGACY_SOURCE_ARTIFACTS)[number]

/** Unsupported storage is stable for this owner/descriptor, not across opens. */
export class JournalLegacyIneligibleError extends JournalLegacyRetentionError {}

export function readJournalLegacySource<T>(read: () => T): T {
  try {
    return read()
  } catch (error) {
    if (isSqliteCorruption(error)) {
      throw new JournalLegacyRetentionError('legacy source is corrupt', 'source-corrupt')
    }
    throw error
  }
}

/** The original has columns no shipped reader accounts for. */
export function legacyInventoryRefusal(
  extraColumns: readonly string[],
  artifact: LegacySourceArtifact
): JournalLegacyRetentionError {
  return new JournalLegacyRetentionError(
    extraColumns.length > 0
      ? 'legacy source has unaccounted columns'
      : 'legacy source has an unknown table',
    'source-inventory',
    artifact
  )
}

/** The original holds rows in a table no shipped reader accounts for. */
export function legacyRecoveryRefusal(artifact: LegacySourceArtifact): JournalLegacyRetentionError {
  return new JournalLegacyRetentionError(
    'legacy source has unaccounted recovery data',
    'source-recovery',
    artifact
  )
}

type DeleteFailure = z.infer<typeof legacyJournalDeleteFailureSchema>

export class JournalLegacyFileLockError extends Error {
  constructor(readonly failure?: DeleteFailure) {
    super('legacy journal lock is unavailable')
  }
}

export function legacyJournalDeleteFailure(
  step: DeleteFailure['delete_step'],
  error: unknown
): DeleteFailure {
  if (error instanceof JournalLegacyFileLockError && error.failure) {
    return error.failure
  }
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  const parsed = legacyJournalDeleteFailureSchema.shape.delete_errno.safeParse(code)
  return { delete_step: step, delete_errno: parsed.success ? parsed.data : 'other' }
}

/**
 * What a failed attempt reports, by kind only: an error's text can name paths or chats. A refusal
 * reports at once; anything else is tried again, and a check still waiting to settle (a compare,
 * an older Orca's writes) reads as pending.
 */
export function legacyProofFailureOutcome(
  error: unknown,
  {
    counts,
    resumed,
    whole
  }: { counts: LegacyProofCounts | null; resumed: boolean; whole: boolean },
  proven: boolean,
  stopping = false,
  step: LegacyJournalRetirementEvent['delete_step'] = 'helper'
): Partial<LegacyJournalRetirementOutcome> {
  const walked = {
    completeness: 'partial',
    counts,
    cumulative: whole && counts !== null,
    resumed
  } as const
  if (error instanceof JournalLegacyRetentionError) {
    return error.reason
      ? {
          outcome: 'refused',
          reason: error.reason,
          artifact: error.artifact ?? 'unknown',
          ...walked,
          // A saved refusal keeps no counts, so later launches can't repeat these: not keyed on.
          cumulative: false
        }
      : { outcome: 'proving', error: 'pending', ...walked }
  }
  // After a finished proof, only the removal itself (its commit or lock) can fail.
  // Quitting closes what the proof waits on, whatever that failure then says.
  const kind = stopping ? 'interrupted' : legacyProofErrorKind(error)
  return proven
    ? {
        outcome: 'delete_failed',
        error: kind,
        ...legacyJournalDeleteFailure(step, error),
        ...walked
      }
    : { outcome: 'proving', error: kind, ...walked }
}

function legacyProofErrorKind(error: unknown): LegacyJournalRetirementEvent['error'] {
  if (!(error instanceof Error)) {
    return 'other'
  }
  if (
    error.name === 'AbortError' ||
    error.message === 'legacy proof was interrupted' ||
    // Quitting stops the conversion the proof waits on.
    error.message === 'journal maintenance stopped'
  ) {
    return 'interrupted'
  }
  if (error.message.includes('conversion')) {
    if (error.name === 'JournalConversionStorageError') {
      return 'storage'
    }
    return 'conversion'
  }
  return isSqliteStorageFailure(error) || isSqliteCorruption(error) ? 'storage' : 'other'
}

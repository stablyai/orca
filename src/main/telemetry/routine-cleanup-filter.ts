import type { EventName } from '#shared/telemetry/telemetry-event-classification'

const ROUTINE_LEGACY_JOURNAL_RETIREMENT_OUTCOMES: ReadonlySet<unknown> = new Set([
  'absent',
  'deleted',
  'deleted_before',
  'proof_complete'
])

const ROUTINE_LEGACY_JOURNAL_RETIREMENT_DEFERS: ReadonlySet<unknown> = new Set([
  'not_owner',
  'no_version',
  'same_version',
  'not_reconciled'
])

let filterRoutineCleanupReports = true

export function setRoutineCleanupFiltering(enabled: boolean): void {
  filterRoutineCleanupReports = enabled
}

export function shouldFilterRoutineCleanupReports(): boolean {
  return filterRoutineCleanupReports
}

function isRoutineLegacyJournalRetirement(props: Readonly<Record<string, unknown>>): boolean {
  if (
    props.error !== 'none' ||
    props.reason !== 'none' ||
    props.delete_step !== undefined ||
    props.delete_errno !== undefined
  ) {
    return false
  }
  if (ROUTINE_LEGACY_JOURNAL_RETIREMENT_OUTCOMES.has(props.outcome)) {
    return props.defer === 'none'
  }
  return props.outcome === 'deferred' && ROUTINE_LEGACY_JOURNAL_RETIREMENT_DEFERS.has(props.defer)
}

export function isRoutineLegacyRetirementFiltered(
  name: EventName,
  props: Readonly<Record<string, unknown>>
): boolean {
  return (
    name === 'legacy_journal_retirement' &&
    filterRoutineCleanupReports &&
    isRoutineLegacyJournalRetirement(props)
  )
}

export function suppressedTrackOutcome(
  observeDailySuppression: boolean,
  name: EventName,
  props: Readonly<Record<string, unknown>>,
  installRate: number | undefined,
  rate: number
): 'daily_suppressed' | 'routine_skipped' | null {
  if (installRate !== undefined || rate !== 0) {
    return null
  }
  if (observeDailySuppression && name === 'agent_started') {
    return 'daily_suppressed'
  }
  return isRoutineLegacyRetirementFiltered(name, props) ? 'routine_skipped' : null
}

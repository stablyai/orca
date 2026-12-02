export const PROVIDER_TURN_FAILURE_KIND = 'providerResponseFailed'
const TURN_FAILURE_PROVENANCE = 'turn_failure'

// These reports are built with provenance first, so ownership can be read without decoding the report.
const TURN_FAILURE_PREFIX = `{"provenance":"${TURN_FAILURE_PROVENANCE}",`

export function encodeTurnFailureResult(
  report: Record<string, unknown> & { provenance?: never }
): string {
  return JSON.stringify({ provenance: TURN_FAILURE_PROVENANCE, ...report })
}

function ownsTurnFailure(result: string | null | undefined): boolean {
  return result?.startsWith(TURN_FAILURE_PREFIX) === true
}

export function dispatchWorkerResult(
  taskResult: string | null | undefined,
  dispatchFailure: string | null | undefined
): string | null {
  return (
    (ownsTurnFailure(taskResult) ? null : taskResult) ??
    (ownsTurnFailure(dispatchFailure) ? (dispatchFailure ?? null) : null)
  )
}

function ownsTurnFailureSql(column: string): string {
  return `substr(${column}, 1, ${TURN_FAILURE_PREFIX.length}) = '${TURN_FAILURE_PREFIX}'`
}

export function sharedTaskResultSql(column: string): string {
  return `CASE WHEN ${ownsTurnFailureSql(column)} THEN NULL ELSE ${column} END`
}

export const DISPATCH_WORKER_RESULT_SQL = `COALESCE(
  ${sharedTaskResultSql('t.result')},
  CASE WHEN ${ownsTurnFailureSql('d.last_failure')} THEN d.last_failure END)`

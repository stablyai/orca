/** Provider failures that end a worker's attempt with its turn. */
export const PROVIDER_TURN_FAILURE_KINDS: ReadonlySet<string | undefined> = new Set([
  'providerResponseFailed',
  'contextFull',
  'providerSafetyStopped'
])
const TURN_FAILURE_PROVENANCE = 'turn_failure'

// These reports are built with provenance first, so ownership can be read without decoding the report.
const TURN_FAILURE_PREFIX = `{"provenance":"${TURN_FAILURE_PROVENANCE}",`

export function encodeTurnFailureResult(
  report: Record<string, unknown> & { provenance?: never }
): string {
  return JSON.stringify({ provenance: TURN_FAILURE_PROVENANCE, ...report })
}

export function ownsTurnFailure(result: string | null | undefined): boolean {
  return result?.startsWith(TURN_FAILURE_PREFIX) === true
}

/** Explicit edits retain their content but release the automatic report's ownership. */
export function explicitTaskResult(result: string | undefined): string | undefined {
  return ownsTurnFailure(result)
    ? result?.replace(TURN_FAILURE_PREFIX, '{"provenance":"task_update",')
    : result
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

export const REMOTE_DISPATCH_WORKER_RESULT_SQL = `COALESCE(
  NULLIF(${sharedTaskResultSql('t.result')}, ''),
  CASE WHEN ${ownsTurnFailureSql('rd.last_failure')} THEN rd.last_failure END,
  (SELECT json_object('subject', m.subject, 'body', m.body)
     FROM message_dispatch_provenance p
     JOIN messages m ON m.id = p.message_id
    WHERE p.dispatch_id = rd.dispatch_id AND m.type = 'worker_done'
      AND CASE WHEN json_valid(m.payload)
        THEN json_type(m.payload, '$._orcaLifecycleRejection.code') END IS NOT 'text'
    ORDER BY m.rowid DESC
    LIMIT 1),
  rd.last_report)`

import { orcaSessionAddressSql } from '../orca-session-address-sql'
import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { RunRow } from '../orchestration-records'

type RunCoordinatorOrcaSessionFields = Pick<
  RunRow,
  'coordinator_orca_session_id' | 'coordinator_orca_session_id_generation' | 'consumer_generation'
>

/** Count a coordinator session id only at its stamped consumer generation; older writers bump generation without clearing it. */
export function currentRunCoordinatorOrcaSessionId(
  run: RunCoordinatorOrcaSessionFields
): OrcaSessionId | null {
  return run.coordinator_orca_session_id_generation === run.consumer_generation
    ? run.coordinator_orca_session_id
    : null
}

/** The same rule in SQL, for a `runs` row named `row` (a table name, alias, or `NEW`). */
export function currentRunCoordinatorOrcaSessionIdSql(row: string): string {
  return `(CASE WHEN ${row}.coordinator_orca_session_id_generation = ${row}.consumer_generation
    THEN ${row}.coordinator_orca_session_id END)`
}

/** The coordinator's `orca_session_id:<id>` address in SQL; NULL when it has no current Orca session id. */
export function currentRunCoordinatorSessionAddressSql(row: string): string {
  return orcaSessionAddressSql(currentRunCoordinatorOrcaSessionIdSql(row))
}

/** Every address the current coordinator of `row` sends mail from, as a SQL `IN` list. */
export function currentRunCoordinatorAddressesSql(row: string): string {
  return `(${row}.coordinator_handle, ${currentRunCoordinatorSessionAddressSql(row)})`
}

/** Whether `from` may hold question `q`, asked by message `asked`: its Run's current coordinator, or,
 *  for a helper's question, the worker it was asked of while that Dispatch is open. `messageId`, for
 *  mail kept here, still knows that worker by its Dispatch once it resumed under another handle. */
export function fromQuestionHolderSql(from: string, messageId?: string): string {
  const recorded = messageId
    ? ` OR EXISTS (SELECT 1 FROM message_dispatch_provenance p
          WHERE p.message_id = ${messageId} AND p.dispatch_id = parent.id)`
    : ''
  return `(EXISTS (SELECT 1 FROM runs r
      WHERE r.id = q.run_id AND asked.to_handle = 'run:' || r.id
        AND ${from} IN ${currentRunCoordinatorAddressesSql('r')})
    OR EXISTS (SELECT 1 FROM dispatch_contexts parent
      WHERE parent.id = substr(asked.to_handle, ${'dispatch:'.length + 1})
        AND parent.run_id = q.run_id AND parent.status IN ('pending', 'dispatched')
        AND (${from} IN (parent.assignee_handle,
          ${orcaSessionAddressSql('parent.assignee_orca_session_id')})${recorded})))`
}

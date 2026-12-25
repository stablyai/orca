import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import {
  STRUCTURED_WORKER_INCARNATION_PREFIX,
  sessionIdFromStructuredWorkerIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import { persistedStructuredWorkerPaneKeyIsValid } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { ORCHESTRATION_TRACE_DISPATCH_LIMIT as limit } from '#shared/orchestration/orchestration-run-pagination'
import { isSelfCreatedDispatch } from '../dispatch-creator-evaluation'
import * as query from './run-trace-query'

const identity = (v: unknown): v is string | null =>
  v === null || (typeof v === 'string' && v.length > 0)

const initialized = new WeakSet<OrchestrationDbConnection['db']>()

export function selectRunTraceRows(
  { db }: OrchestrationDbConnection,
  { runId }: { runId: string }
) {
  if (!initialized.has(db)) {
    db.function(
      'orca_trace_party',
      (creator_handle, creator_pane_key, assignee_handle, assignee_pane_key) => {
        if (
          !identity(creator_handle) ||
          !identity(creator_pane_key) ||
          !identity(assignee_handle) ||
          !identity(assignee_pane_key)
        ) {
          return -1
        }
        return Number(
          isSelfCreatedDispatch({
            creator_handle,
            creator_pane_key,
            assignee_handle,
            assignee_pane_key
          })
        )
      }
    )
    db.function('orca_trace_session', (id, handle, incarnation, pane) => {
      if (
        !identity(handle) ||
        !identity(incarnation) ||
        !identity(pane) ||
        (id !== null && (typeof id !== 'string' || !isOrcaSessionId(id)))
      ) {
        return 0
      }
      if (handle?.startsWith(ORCA_SESSION_ADDRESS_PREFIX)) {
        return Number(
          id !== null &&
            parseOrcaSessionAddress(handle) === id &&
            incarnation === null &&
            pane === null
        )
      }
      if (
        isStructuredWorkerHandle(handle) ||
        incarnation?.startsWith(STRUCTURED_WORKER_INCARNATION_PREFIX)
      ) {
        return Number(
          isStructuredWorkerHandle(handle) &&
            id !== null &&
            sessionIdFromStructuredWorkerIncarnation(incarnation) === id &&
            persistedStructuredWorkerPaneKeyIsValid(pane, id)
        )
      }
      return Number(id === null)
    })
    db.function('orca_trace_order', (end, start) =>
      Math.sign(query.upper(query.recordedMs(end), end) - (query.recordedMs(start) ?? 0))
    )
    db.function('orca_trace_host', query.hostCoverage)
    db.function('orca_trace_terminal', query.terminal)
    initialized.add(db)
  }
  return db.prepare(query.RUN_TRACE_QUERY).all(runId, limit + 1)
}

// How an open Dispatch holds a structured worker's agent against the idle sweep. Only the sweep reads
// this; every other reader of open Dispatches, and every release, keeps `structuredWorkerOwesWork`.

import type { AgentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { ownedWorkerIncarnation } from './structured-worker-custody'

/** `none`: no open Dispatch. `holds`: it holds the agent and renews its quiet clock (main). `lapsable`:
 *  it holds the agent only for the Dispatch hold window, after which a quiet agent is stopped. */
export type OpenDispatchHold = 'none' | 'holds' | 'lapsable'

/** Providers whose agent a later message reliably resumes from its recorded conversation. */
const LAPSABLE_PROVIDERS: ReadonlySet<string> = new Set(['claude', 'codex'])

/** Worker start or stop states in doubt: the agent may not yet run, or may still be stopping. A
 *  `start_unknown` worker is not confirmed started, so it holds too. */
const UNSETTLED_WORKER_STATES: ReadonlySet<string> = new Set([
  'starting',
  'start_unknown',
  'stopping',
  'stop_unknown'
])

type OpenDispatchRow = { worker_state: unknown; remote: unknown; federated: unknown }

/**
 * Lapsable only when every open Dispatch on the worker's incarnation is local (no remote attachment
 * or federation row) with a settled worker row, and the agent can resume: a Claude or Codex
 * conversation with a recorded provider handle. Anything else holds, as on main.
 */
export function structuredWorkerOpenDispatchHold(
  db: OrchestrationDb | null,
  record: Pick<
    AgentSessionConversationView,
    'sessionId' | 'location' | 'provider' | 'providerHandleChain'
  >
): OpenDispatchHold {
  const incarnation = db && ownedWorkerIncarnation(db, record)
  if (!db || !incarnation) {
    return 'none'
  }
  const rows: unknown[] = db.db
    .prepare(
      `SELECT worker.state AS worker_state,
              EXISTS (SELECT 1 FROM remote_dispatch_attachments remote
                       WHERE remote.dispatch_id = dispatch.id) AS remote,
              EXISTS (SELECT 1 FROM federated_dispatches federated
                       WHERE federated.dispatch_id = dispatch.id) AS federated
         FROM dispatch_contexts dispatch
         LEFT JOIN worker_dispatches worker ON worker.dispatch_id = dispatch.id
        WHERE dispatch.process_incarnation = ? AND dispatch.status IN ('pending', 'dispatched')`
    )
    .all(incarnation)
  if (rows.length === 0) {
    return 'none'
  }
  const resumable = LAPSABLE_PROVIDERS.has(record.provider) && record.providerHandleChain.length > 0
  return resumable && rows.every(lapsableRow) ? 'lapsable' : 'holds'
}

function lapsableRow(row: unknown): boolean {
  if (typeof row !== 'object' || row === null) {
    return false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT above names exactly these columns; each is checked below.
  const { worker_state: state, remote, federated } = row as OpenDispatchRow
  // No worker row means no settled start to judge, so it holds.
  return typeof state === 'string' && !UNSETTLED_WORKER_STATES.has(state) && !remote && !federated
}

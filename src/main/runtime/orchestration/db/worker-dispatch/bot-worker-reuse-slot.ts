import {
  WORKER_SETTLED_STATES,
  type WorkerTerminalResourceRow
} from '../../terminal-authority/release/worker-terminal-ownership'
import { OrchestrationError } from '../../orchestration-error'
import { isEquivalentPaneKey } from '../pane-key-match'
import type { OrchestrationDb } from '../orchestration-db'

export type BotWorkerReuseTerminal = {
  terminalHandle: string
  paneKey: string
  processIncarnation: string | null
  hostScope: string | null
}

function hasInFlightReplacement(db: OrchestrationDb, ownerDispatchId: string): boolean {
  const row = db.db
    .prepare(
      `SELECT 1 AS present
       FROM worker_dispatches
       WHERE replaces_dispatch_id = ?
         AND state IN ('starting', 'start_unknown')
       LIMIT 1`
    )
    .get(ownerDispatchId)
  return row !== undefined
}

/**
 * Resolves the settled kept-open Dispatch whose slot an explicit `--terminal` reuse start is
 * taking over. Checks exact process-incarnation custody first, then falls back to the unique
 * kept-open retained resource on the same pane when a slept worker exited back to its shell.
 */
export function resolveReuseExcludedDispatchId(
  db: OrchestrationDb,
  reuseTerminal: BotWorkerReuseTerminal | undefined
): string | undefined {
  if (!reuseTerminal?.paneKey) {
    return undefined
  }
  if (db.findActiveDispatchForAssignee(reuseTerminal.terminalHandle, reuseTerminal.paneKey)) {
    return undefined
  }
  if (reuseTerminal.processIncarnation) {
    const exact = db.findTransferableWorkerTerminalResource({
      terminalHandle: reuseTerminal.terminalHandle,
      paneKey: reuseTerminal.paneKey,
      processIncarnation: reuseTerminal.processIncarnation,
      hostScope: reuseTerminal.hostScope
    })
    if (exact) {
      return hasInFlightReplacement(db, exact.owner_dispatch_id)
        ? undefined
        : exact.owner_dispatch_id
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over worker_terminal_resources matches WorkerTerminalResourceRow.
  const candidates = db.db
    .prepare(
      `SELECT * FROM worker_terminal_resources
       WHERE host_scope IS ?
         AND ownership_state != 'released'
         AND pane_key IS NOT NULL`
    )
    .all(reuseTerminal.hostScope) as WorkerTerminalResourceRow[]
  const onPane = candidates.filter(
    (candidate) =>
      candidate.pane_key !== null && isEquivalentPaneKey(candidate.pane_key, reuseTerminal.paneKey)
  )
  const releasingCandidates = reuseTerminal.processIncarnation
    ? onPane.filter(
        (candidate) =>
          candidate.process_incarnation === null ||
          candidate.process_incarnation === reuseTerminal.processIncarnation
      )
    : onPane
  if (
    releasingCandidates.some((candidate) =>
      ['requested', 'releasing', 'unknown'].includes(candidate.release_state)
    )
  ) {
    throw new OrchestrationError(
      'terminal_release_in_progress',
      `Terminal ${reuseTerminal.terminalHandle} has a release in progress; wait for cleanup or use another terminal.`
    )
  }
  const kept = onPane.filter((candidate) => {
    const state =
      db.getWorkerDispatch(candidate.owner_dispatch_id)?.state ??
      db.getRemoteDispatchAttachment(candidate.owner_dispatch_id)?.state
    return (
      candidate.ownership_state === 'owned' &&
      candidate.release_state === 'retained' &&
      (candidate.retained_reason === 'user_kept' ||
        candidate.retained_reason === 'user_requested') &&
      state !== undefined &&
      WORKER_SETTLED_STATES.includes(state)
    )
  })
  if (kept.length !== 1) {
    return undefined
  }
  return hasInFlightReplacement(db, kept[0].owner_dispatch_id)
    ? undefined
    : kept[0].owner_dispatch_id
}

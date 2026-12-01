import { OrchestrationError } from '../../orchestration-error'
import { isEquivalentPaneKey } from '../pane-key-match'
import type { OrchestrationDb } from '../orchestration-db'
import type { SleptAgentResume } from '../worker-dispatch/worker-dispatch-authority'
import {
  requireRetainedWorkerTerminal,
  type RetainedWorkerAuthority
} from './worker-terminal-transfer'

/** The exact retained session a `--same-session` retry was admitted for: its row and live process. */
export type RetainedSessionPin = RetainedWorkerAuthority & { worktreeId: string }

/** Retained rows a retry may take: kept open by a person, never one retained for recovery or takeover. */
const RETRY_REUSABLE_RETAINED_REASONS: readonly (string | null)[] = ['user_requested', 'user_kept']

/** Under the caller's write transaction: the pinned row is still the retried Dispatch's, unreleased,
 *  with the same pane and process, so a retry never takes a released, closing or replaced session. */
export function requireRetainedSessionOfRetry(db: OrchestrationDb, pin: RetainedSessionPin): void {
  requireRetainedWorkerTerminal(db, pin, pin.worktreeId)
  const row = db.getWorkerTerminalResource(pin.resourceId)
  if (
    row?.release_state === 'retained' &&
    !RETRY_REUSABLE_RETAINED_REASONS.includes(row.retained_reason)
  ) {
    throw new OrchestrationError(
      'worker_identity_changed',
      `The session Dispatch ${pin.ownerDispatchId} retained is held for ${row.retained_reason ?? 'recovery'}, not kept open for reuse. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

/** In the claim transaction, once the pin is checked: the retry holds the session from here on,
 *  so a release of the retried Dispatch cannot close it, and a start that fails before its bind
 *  leaves it with the retry, which the next `--retry-of` names. */
export function reserveRetainedSessionOfRetry(
  db: OrchestrationDb,
  pin: RetainedSessionPin | undefined,
  dispatchId: string,
  endpointId: string | null | undefined
): void {
  if (!pin) {
    return
  }
  db.transferWorkerTerminalResourceStatement({
    resourceId: pin.resourceId,
    toDispatchId: dispatchId,
    terminalHandle: pin.handle,
    paneKey: pin.paneKey,
    processIncarnation: pin.processIncarnation,
    endpointId: endpointId ?? null,
    hostScope: pin.hostScope
  })
}

/** At the bind, in its transaction: the start still holds the reserved row, and the live process is
 *  the pinned one, or exactly the process the start's wake resumed from it (recorded here as the
 *  row's), never one that replaced that resume. */
export function bindReservedSessionOfRetry(
  db: OrchestrationDb,
  pin: RetainedSessionPin,
  dispatchId: string,
  live: { paneKey: string | null; processIncarnation: string | null; hostScope: string | null },
  resume: SleptAgentResume | null | undefined
): void {
  const row = db.getWorkerTerminalResourceByOwner(dispatchId)
  const reusable =
    row?.release_state === 'not_requested' ||
    (row?.release_state === 'retained' &&
      RETRY_REUSABLE_RETAINED_REASONS.includes(row.retained_reason))
  if (
    !row ||
    !reusable ||
    row.id !== pin.resourceId ||
    row.ownership_state !== 'owned' ||
    !row.pane_key ||
    !live.paneKey ||
    !live.processIncarnation ||
    !isEquivalentPaneKey(row.pane_key, live.paneKey) ||
    row.host_scope !== live.hostScope ||
    (resume
      ? row.process_incarnation !== resume.sleptIncarnation ||
        live.processIncarnation !== resume.resumedIncarnation
      : row.process_incarnation !== live.processIncarnation) ||
    db.workerTerminalResourceHasIdentityConflict(row.id)
  ) {
    throw new OrchestrationError(
      'worker_identity_changed',
      `The session Dispatch ${pin.ownerDispatchId} retained was replaced or released before the retry was handed over, so no brief was sent.`
    )
  }
  if (row.process_incarnation !== live.processIncarnation) {
    db.db
      .prepare(
        `UPDATE worker_terminal_resources
         SET process_incarnation = ?, endpoint_incarnation = ?, updated_at = datetime('now')
         WHERE id = ? AND owner_dispatch_id = ?`
      )
      .run(live.processIncarnation, live.processIncarnation, row.id, dispatchId)
  }
}

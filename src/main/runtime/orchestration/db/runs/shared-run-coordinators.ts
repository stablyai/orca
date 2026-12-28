import type { OrchestrationDb } from '../orchestration-db'
import type { OrchestrationCoordinatorKey } from '../../addressing/orchestration-caller-identity'
import { mailboxAddressOf } from '../../addressing/orchestration-caller-identity'
import { isEquivalentPaneKey, paneKeyMatchSuffix } from '../pane-key-match'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'

type SharedRunBinding = {
  run_id: string
  binding_key: string
  terminal_handle: string | null
  pane_key: string | null
  orca_session_id: OrcaSessionId | null
}

export const SHARED_RUN_COORDINATORS_SQL = `
CREATE TABLE IF NOT EXISTS shared_run_coordinators (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  binding_key TEXT NOT NULL,
  terminal_handle TEXT,
  pane_key TEXT,
  pane_suffix TEXT,
  orca_session_id TEXT,
  PRIMARY KEY (run_id, binding_key)
);
CREATE INDEX IF NOT EXISTS idx_shared_run_coordinators_pane
  ON shared_run_coordinators(pane_suffix);
CREATE INDEX IF NOT EXISTS idx_shared_run_coordinators_session
  ON shared_run_coordinators(orca_session_id);
CREATE TRIGGER IF NOT EXISTS trg_runs_forget_shared_coordinators
AFTER DELETE ON runs BEGIN
  DELETE FROM shared_run_coordinators WHERE run_id = OLD.id;
END;
`

export function sharedRunBindings(db: OrchestrationDb, caller: OrchestrationCoordinatorKey) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection names exactly the schema-owned binding columns.
  const rows = db.db
    .prepare(
      `SELECT run_id, binding_key, terminal_handle, pane_key, orca_session_id FROM shared_run_coordinators
       WHERE pane_suffix = ? OR orca_session_id = ?`
    )
    .all(
      caller.paneKey === null ? null : paneKeyMatchSuffix(caller.paneKey),
      caller.orcaSessionId
    ) as SharedRunBinding[]
  return rows.filter(
    (row) =>
      (caller.orcaSessionId !== null && row.orca_session_id === caller.orcaSessionId) ||
      (caller.paneKey !== null &&
        typeof row.pane_key === 'string' &&
        isEquivalentPaneKey(row.pane_key, caller.paneKey))
  )
}

export function sharedRunBindingKey(caller: OrchestrationCoordinatorKey): string {
  return caller.orcaSessionId ? `session:${caller.orcaSessionId}` : `pane:${caller.paneKey}`
}

/** Called inside the Run mutation's transaction; joining never replaces the mailbox consumer. */
export function joinSharedRun(
  db: OrchestrationDb,
  runId: string,
  caller: OrchestrationCoordinatorKey
): boolean {
  const bindingKey = sharedRunBindingKey(caller)
  const existing = sharedRunBindings(db, caller).find((binding) => binding.run_id === runId)
  if (
    existing?.binding_key === bindingKey &&
    existing.terminal_handle === caller.terminalHandle &&
    existing.pane_key === caller.paneKey &&
    existing.orca_session_id === caller.orcaSessionId
  ) {
    return false
  }
  // Refreshing the same member's binding is not a departure, so its sender grants stay.
  leaveSharedRun(db, runId, caller, bindingKey)
  db.db
    .prepare(
      `INSERT OR REPLACE INTO shared_run_coordinators
       (run_id, binding_key, terminal_handle, pane_key, pane_suffix, orca_session_id)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      runId,
      bindingKey,
      caller.terminalHandle,
      caller.paneKey,
      caller.paneKey === null ? null : paneKeyMatchSuffix(caller.paneKey),
      caller.orcaSessionId
    )
  for (const address of new Set([
    mailboxAddressOf(caller),
    caller.orcaSessionId ? formatOrcaSessionAddress(caller.orcaSessionId) : null
  ])) {
    if (address !== null) {
      db.runCoordinatorMail.rememberRunCoordinatorHandle(runId, address)
      db.runCoordinatorMail.routeAllUnreadDirectMessagesToRunMailbox(runId, address)
    }
  }
  return true
}

/** Files the member's unread direct mail with the Run before it leaves; returns the addresses it moved. */
export function routeSharedMemberDirectMail(
  db: OrchestrationDb,
  runId: string,
  caller: OrchestrationCoordinatorKey
): string[] {
  const addresses = sharedRunBindings(db, caller).flatMap((binding) =>
    binding.run_id === runId
      ? [
          ...(binding.terminal_handle ? [binding.terminal_handle] : []),
          ...(binding.orca_session_id ? [formatOrcaSessionAddress(binding.orca_session_id)] : [])
        ]
      : []
  )
  return [...new Set(addresses)].filter(
    (address) => db.runCoordinatorMail.routeAllUnreadDirectMessagesToRunMailbox(runId, address) > 0
  )
}

/** The chats coordinating a shared Run with no terminal of their own. */
export function sharedRunChats(db: OrchestrationDb, runId: string): string[] {
  return db.db
    .prepare(
      `SELECT orca_session_id FROM shared_run_coordinators
       WHERE run_id = ? AND terminal_handle IS NULL AND pane_key IS NULL`
    )
    .all(runId)
    .flatMap((row) => (typeof row.orca_session_id === 'string' ? [row.orca_session_id] : []))
}

export function leaveSharedRun(
  db: OrchestrationDb,
  runId: string,
  caller: OrchestrationCoordinatorKey,
  keepBindingKey?: string
): void {
  for (const binding of sharedRunBindings(db, caller)) {
    if (binding.run_id === runId && binding.binding_key !== keepBindingKey) {
      db.db
        .prepare('DELETE FROM shared_run_coordinators WHERE run_id = ? AND binding_key = ?')
        .run(runId, binding.binding_key)
      // A departed member's grants never revive if it joins again.
      db.db
        .prepare('DELETE FROM run_sender_grants WHERE run_id = ? AND granter_binding_key = ?')
        .run(runId, binding.binding_key)
    }
  }
}

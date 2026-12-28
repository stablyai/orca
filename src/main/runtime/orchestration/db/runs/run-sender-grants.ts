import type { OrchestrationDb } from '../orchestration-db'
import type { RunRow } from '../orchestration-records'
import type { OrchestrationCoordinatorKey } from '../../addressing/orchestration-caller-identity'
import {
  HEADLESS_COORDINATOR_KEY_PREFIX,
  headlessCoordinatorKey
} from '../../addressing/headless-coordinator-key'
import { OrchestrationError } from '../../orchestration-error'
import { exposeRunTimestamps } from '../utc-timestamp'
import { sharedRunBindingKey, sharedRunBindings } from './shared-run-coordinators'

// A sender may start workers in one Run and follow up any of them without joining its
// coordinators. The grant lapses when the granting coordinator stops coordinating.
export const RUN_SENDER_GRANTS_SQL = `
CREATE TABLE IF NOT EXISTS run_sender_grants (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  sender_key TEXT NOT NULL,
  granted_generation INTEGER NOT NULL,
  granter_binding_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (run_id, sender_key)
);
CREATE TRIGGER IF NOT EXISTS trg_runs_forget_sender_grants
AFTER DELETE ON runs BEGIN
  DELETE FROM run_sender_grants WHERE run_id = OLD.id;
END;
`

type RunSenderGrantRow = {
  sender_key: string
  granted_generation: number
  granter_binding_key: string | null
}

/** The binding key a granted sender presents; only headless `bot:<name>` callers can be senders. */
export function runSenderKey(sender: string): string {
  const key = headlessCoordinatorKey(sender)
  if (key === null) {
    throw new OrchestrationError(
      'invalid_argument',
      `--sender must be a headless caller named bot:<name>, not ${sender}. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return key
}

function grantIsCurrent(db: OrchestrationDb, run: RunRow, grant: RunSenderGrantRow): boolean {
  if (run.legacy !== 0 || run.consumer_generation !== grant.granted_generation) {
    return false
  }
  if (!run.shared) {
    return true
  }
  return (
    db.db
      .prepare('SELECT 1 FROM shared_run_coordinators WHERE run_id = ? AND binding_key = ?')
      .get(run.id, grant.granter_binding_key) !== undefined
  )
}

/** The Run when `caller` holds a current sender grant for it; the one rule every admission uses. */
export function grantedSenderRun(
  db: OrchestrationDb,
  caller: OrchestrationCoordinatorKey,
  runId: string
): RunRow | undefined {
  if (caller.orcaSessionId !== null || caller.paneKey === null) {
    return undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection names exactly the grant columns.
  const grant = db.db
    .prepare(
      `SELECT sender_key, granted_generation, granter_binding_key FROM run_sender_grants
       WHERE run_id = ? AND sender_key = ?`
    )
    .get(runId, caller.paneKey) as RunSenderGrantRow | undefined
  const run = grant ? db.runs.getRunRaw(runId) : undefined
  return run && grant && grantIsCurrent(db, run, grant) ? exposeRunTimestamps(run) : undefined
}

/** Re-checked where a sender's Dispatch commits, so a revocation that already returned wins. */
export function requireGrantedSenderRun(
  db: OrchestrationDb,
  caller: OrchestrationCoordinatorKey,
  runId: string
): RunRow {
  const run = grantedSenderRun(db, caller, runId)
  if (!run) {
    throw new OrchestrationError(
      'consumer_fenced',
      `This sender's grant for Run ${runId} was revoked or lapsed. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return run
}

/** Called by a caller that coordinates `run`; re-granting replaces the earlier grant. */
export function grantRunSender(
  db: OrchestrationDb,
  run: RunRow,
  granter: OrchestrationCoordinatorKey,
  senderKey: string
): void {
  if (db.peerRuns.getPeerRun(run.id)) {
    throw new OrchestrationError(
      'consumer_fenced',
      `Run ${run.id} is coordinated from a paired Orca; grant senders there. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  if (granter.paneKey === senderKey) {
    throw new OrchestrationError(
      'invalid_argument',
      'A coordinator cannot grant itself sender access. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const granterBindingKey = run.shared
    ? (sharedRunBindings(db, granter).find((binding) => binding.run_id === run.id)?.binding_key ??
      sharedRunBindingKey(granter))
    : null
  db.db
    .prepare(
      `INSERT INTO run_sender_grants (run_id, sender_key, granted_generation, granter_binding_key)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(run_id, sender_key) DO UPDATE SET
         granted_generation = excluded.granted_generation,
         granter_binding_key = excluded.granter_binding_key,
         created_at = datetime('now')`
    )
    .run(run.id, senderKey, run.consumer_generation, granterBindingKey)
}

export function revokeRunSender(db: OrchestrationDb, runId: string, senderKey: string): boolean {
  return (
    db.db
      .prepare('DELETE FROM run_sender_grants WHERE run_id = ? AND sender_key = ?')
      .run(runId, senderKey).changes > 0
  )
}

/** Each sender named on the Run and whether its grant still holds. */
export function listRunSenders(
  db: OrchestrationDb,
  run: RunRow
): { sender: string; current: boolean }[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection names exactly the grant columns.
  const grants = db.db
    .prepare(
      `SELECT sender_key, granted_generation, granter_binding_key FROM run_sender_grants
       WHERE run_id = ? ORDER BY sender_key`
    )
    .all(run.id) as RunSenderGrantRow[]
  return grants.map((grant) => ({
    sender: `bot:${grant.sender_key.slice(HEADLESS_COORDINATOR_KEY_PREFIX.length)}`,
    current: grantIsCurrent(db, run, grant)
  }))
}

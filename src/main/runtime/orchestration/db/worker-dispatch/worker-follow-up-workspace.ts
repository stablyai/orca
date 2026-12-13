import { readWorkerTerminalHostScope } from '../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import { OrchestrationError } from '../../orchestration-error'
import { WORKER_SETTLED_STATES } from '../../terminal-authority/release/worker-terminal-ownership'
import { assertWorkerFollowUpUnclaimed } from '../dispatch-context/worker-follow-up-lineage'
import type { OrchestrationDb } from '../orchestration-db'
import { WORKER_DISPATCH_WORKTREE_EXPR } from './worker-created-worktrees'

const settled = WORKER_SETTLED_STATES.map((state) => `'${state}'`).join(', ')

// A start can reserve its target before it has a terminal. Home-side federation mirrors run elsewhere.
const occupants = `SELECT d.host_scope
  FROM worker_dispatches w
  LEFT JOIN dispatch_contexts d ON d.id = w.dispatch_id
  WHERE ${WORKER_DISPATCH_WORKTREE_EXPR} = ? AND w.state NOT IN (${settled})
    AND NOT EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = w.dispatch_id)
  UNION ALL
  SELECT r.host_scope
  FROM remote_dispatch_attachments a
  LEFT JOIN worker_terminal_resources r ON r.owner_dispatch_id = a.dispatch_id
  WHERE a.worktree_id = ? AND a.state NOT IN (${settled})`

export function assertWorkerFollowUpAvailable(
  db: OrchestrationDb,
  followUpOf: string,
  restartWorkspace?: { worktreeId: string; ownerId: string }
): void {
  assertWorkerFollowUpUnclaimed(db, followUpOf)
  if (!restartWorkspace) {
    return
  }
  const { worktreeId, ownerId } = restartWorkspace
  const prior =
    db.getWorkerTerminalResourceByOwner(ownerId)?.host_scope ??
    db.getDispatchContextById(ownerId)?.host_scope
  const target = readWorkerTerminalHostScope(prior)
  for (const row of db.db.prepare(occupants).all(worktreeId, worktreeId)) {
    const scope = readWorkerTerminalHostScope(
      typeof row.host_scope === 'string' ? row.host_scope : null
    )
    // Before authority attaches the host can still be unknown. Only skip a proven different host.
    if (
      (scope.kind === 'local' || scope.kind === 'remote') &&
      (target.kind === 'local' || target.kind === 'remote') &&
      (scope.kind !== target.kind || scope.id !== target.id)
    ) {
      continue
    }
    throw new OrchestrationError(
      'worker_workspace_busy',
      'Another worker is using this workspace. Wait for it to finish before restarting this worker, or start a new worker in a different workspace.',
      { effectsApplied: false }
    )
  }
}

import type { OrchestrationDb } from '../orchestration-db'
import type { RpcContext } from '../../../rpc/core'

/** Which of this coordinator's checkouts a host's repository is (owner-set), and which host repo
 *  each Task placed on a host works in. The credential gateway takes git scope only from these. */
export const HOST_REPO_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS host_repo_links (
  environment_id   TEXT NOT NULL,
  host_repo        TEXT NOT NULL,
  checkout_path    TEXT NOT NULL,
  updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (environment_id, host_repo)
);
CREATE TABLE IF NOT EXISTS host_task_repos (
  task_id          TEXT NOT NULL,
  environment_id   TEXT NOT NULL,
  -- The host repo the start named (--repo); null for a new-child start under the caller's workspace.
  host_repo        TEXT,
  caller_worktree  TEXT,
  recorded_at      TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (task_id, environment_id)
);
CREATE TABLE IF NOT EXISTS host_repo_selectors (
  environment_id   TEXT NOT NULL,
  host_repo        TEXT NOT NULL,
  portable_repo    TEXT NOT NULL,
  PRIMARY KEY (environment_id, host_repo)
);
`

export function recordHostRepoSelector(
  db: OrchestrationDb,
  environmentId: string,
  hostRepo: string,
  portableRepo: string
): void {
  db.db
    .prepare(
      `INSERT INTO host_repo_selectors (environment_id, host_repo, portable_repo) VALUES (?, ?, ?)
       ON CONFLICT(environment_id, host_repo) DO UPDATE SET portable_repo = excluded.portable_repo`
    )
    .run(environmentId, hostRepo, portableRepo)
}

export function readHostRepoSelector(
  db: OrchestrationDb,
  environmentId: string,
  hostRepo: string
): string | null {
  const row = db.db
    .prepare(
      'SELECT portable_repo FROM host_repo_selectors WHERE environment_id = ? AND host_repo = ?'
    )
    .get(environmentId, hostRepo)
  return typeof row?.portable_repo === 'string' ? row.portable_repo : null
}

/** Host repo selectors compare case-insensitively, without a trailing slash or .git. */
export function hostRepoKey(selector: string): string {
  return selector
    .trim()
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase()
}

export function linkHostRepo(
  db: OrchestrationDb,
  environmentId: string,
  hostRepo: string,
  checkoutPath: string
): void {
  db.db
    .prepare(
      `INSERT INTO host_repo_links (environment_id, host_repo, checkout_path) VALUES (?, ?, ?)
       ON CONFLICT(environment_id, host_repo) DO UPDATE SET checkout_path = excluded.checkout_path,
         updated_at = datetime('now')`
    )
    .run(environmentId, hostRepoKey(hostRepo), checkoutPath)
}

export function unlinkHostRepo(
  db: OrchestrationDb,
  environmentId: string,
  hostRepo: string
): boolean {
  const result = db.db
    .prepare('DELETE FROM host_repo_links WHERE environment_id = ? AND host_repo = ?')
    .run(environmentId, hostRepoKey(hostRepo))
  return Number(result.changes) > 0
}

export type HostRepoLink = { environmentId: string; hostRepo: string; checkoutPath: string }

export function listHostRepoLinks(db: OrchestrationDb, environmentId?: string): HostRepoLink[] {
  const rows = environmentId
    ? db.db.prepare('SELECT * FROM host_repo_links WHERE environment_id = ?').all(environmentId)
    : db.db.prepare('SELECT * FROM host_repo_links').all()
  return rows.flatMap((row) =>
    typeof row.environment_id === 'string' &&
    typeof row.host_repo === 'string' &&
    typeof row.checkout_path === 'string'
      ? [
          {
            environmentId: row.environment_id,
            hostRepo: row.host_repo,
            checkoutPath: row.checkout_path
          }
        ]
      : []
  )
}

export function linkedCheckout(
  db: OrchestrationDb,
  environmentId: string,
  hostRepo: string
): string | null {
  const row = db.db
    .prepare('SELECT checkout_path FROM host_repo_links WHERE environment_id = ? AND host_repo = ?')
    .get(environmentId, hostRepoKey(hostRepo))
  return typeof row?.checkout_path === 'string' ? row.checkout_path : null
}

export function recordHostTaskRepo(
  db: OrchestrationDb,
  record: {
    taskId: string
    environmentId: string
    hostRepo: string | null
    callerWorktree: string | null
  }
): void {
  db.db
    .prepare(
      `INSERT INTO host_task_repos (task_id, environment_id, host_repo, caller_worktree)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(task_id, environment_id) DO UPDATE SET host_repo = excluded.host_repo,
         caller_worktree = excluded.caller_worktree, recorded_at = datetime('now')`
    )
    .run(record.taskId, record.environmentId, record.hostRepo, record.callerWorktree)
}

/** The repo a Task's start named on one host; null when none was recorded there. */
export function readHostTaskRepo(
  db: OrchestrationDb,
  taskId: string,
  environmentId: string
): Pick<HostWork, 'hostRepo' | 'callerWorktree'> | null {
  const row = db.db
    .prepare(
      `SELECT host_repo, caller_worktree FROM host_task_repos
        WHERE task_id = ? AND environment_id = ?`
    )
    .get(taskId, environmentId)
  return row
    ? {
        hostRepo: typeof row.host_repo === 'string' ? row.host_repo : null,
        callerWorktree: typeof row.caller_worktree === 'string' ? row.caller_worktree : null
      }
    : null
}

export type HostWork = {
  taskId: string
  dispatchId: string | null
  hostRepo: string | null
  callerWorktree: string | null
}

/**
 * The work this coordinator has on a host now: starts not yet answered and Dispatches the host
 * owns that have not settled, with the repo each Task's start named.
 */
export function activeHostWork(db: OrchestrationDb, environmentId: string): HostWork[] {
  const rows = db.db
    .prepare(
      `SELECT w.task_id, w.dispatch_id, r.host_repo, r.caller_worktree FROM (
         SELECT task_id, NULL AS dispatch_id FROM remote_placements
          WHERE environment_id = ?1 AND state = 'reserved'
         UNION
         SELECT task_id, dispatch_id FROM remote_dispatches
          WHERE environment_id = ?1 AND task_settled_here = 0
            AND (CASE WHEN worker_state IS NULL THEN status IN ('pending', 'dispatched')
                 ELSE worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned') END)
       ) w LEFT JOIN host_task_repos r ON r.task_id = w.task_id AND r.environment_id = ?1`
    )
    .all(environmentId)
  return rows.flatMap((row) =>
    typeof row.task_id === 'string'
      ? [
          {
            taskId: row.task_id,
            dispatchId: typeof row.dispatch_id === 'string' ? row.dispatch_id : null,
            hostRepo: typeof row.host_repo === 'string' ? row.host_repo : null,
            callerWorktree: typeof row.caller_worktree === 'string' ? row.caller_worktree : null
          }
        ]
      : []
  )
}

/** Which repo a start on a host works in, so the credential gateway can scope the host's own git to it: the
 *  --repo it named there, or for a new-child the caller's workspace here. */
export function recordStartRepo(
  db: OrchestrationDb,
  taskId: string,
  environmentId: string,
  params: { repo?: string; worktree?: string },
  caller: RpcContext['orchestrationCaller']
): void {
  const workspace =
    params.worktree === 'new-child' && caller && caller.kind !== 'peer' ? caller.workspaceId : null
  recordHostTaskRepo(db, {
    taskId,
    environmentId,
    hostRepo: params.repo ?? null,
    callerWorktree: workspace
  })
}

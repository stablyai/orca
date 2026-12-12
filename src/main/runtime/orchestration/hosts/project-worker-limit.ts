import type { OrchestrationDb } from '../db/orchestration-db'
import { listActiveHostWork } from '../db/hosts/host-load'
import { hostRepoKey } from '../db/hosts/host-repo-store'
import { listProjectNeeds, readProjectLimit } from '../db/hosts/host-work-needs-store'
import { allHolds } from './host-placement-holds'

/**
 * Every project key a repo selector counts under: the selector as named (normalized) and each of
 * this coordinator's checkouts it is linked to (host-repo-link), so a limit set through either
 * holds for every spelling linked to the same checkout and survives a link being removed.
 */
export function projectKeysFor(db: OrchestrationDb, repo: string): string[] {
  const key = hostRepoKey(repo)
  const linked = db.db
    .prepare('SELECT DISTINCT checkout_path FROM host_repo_links WHERE host_repo = ? ORDER BY 1')
    .all(key)
    .flatMap((row) =>
      typeof row.checkout_path === 'string' ? [`checkout:${row.checkout_path}`] : []
    )
  return [key, ...linked]
}

/** The project keys a start counts under: those of the repo it names (--repo), else none. */
export function projectKeysOf(db: OrchestrationDb, values: Record<string, unknown>): string[] {
  return typeof values.repo === 'string' && values.repo.trim()
    ? projectKeysFor(db, values.repo)
    : []
}

/** Workers counted under a project key now on every host and pool, starts in flight included. */
export function projectWorkerCount(db: OrchestrationDb, projectKey: string): number {
  const recorded = listProjectNeeds(db, projectKey)
  const counted = new Set<string>()
  for (const environmentId of new Set(recorded.map((r) => r.environmentId))) {
    const active = listActiveHostWork(db, environmentId)
    const keys = new Set(active.flatMap((w) => (w.requestKey ? [w.requestKey] : [])))
    const dispatches = new Set(active.flatMap((w) => (w.dispatchId ? [w.dispatchId] : [])))
    for (const r of recorded) {
      if (
        r.environmentId === environmentId &&
        (keys.has(r.requestKey) || (r.dispatchId !== null && dispatches.has(r.dispatchId)))
      ) {
        counted.add(r.requestKey)
      }
    }
  }
  const holds = allHolds().filter(
    (h) => h.projectKeys?.includes(projectKey) && !(h.key !== undefined && counted.has(h.key))
  )
  return counted.size + holds.length
}

/** The strictest limit among a start's project keys, if any. */
export function strictestProjectLimit(
  db: OrchestrationDb,
  projectKeys: readonly string[]
): { projectKey: string; max: number } | null {
  let strictest: { projectKey: string; max: number } | null = null
  for (const projectKey of projectKeys) {
    const max = readProjectLimit(db, projectKey)
    if (max !== null && (strictest === null || max < strictest.max)) {
      strictest = { projectKey, max }
    }
  }
  return strictest
}

/** Why the project may not start another worker now (the first limit it is at, with numbers). */
export function projectLimitRefusal(
  db: OrchestrationDb,
  projectKeys: readonly string[]
): string | null {
  for (const projectKey of projectKeys) {
    const max = readProjectLimit(db, projectKey)
    if (max === null) {
      continue
    }
    const running = projectWorkerCount(db, projectKey)
    if (running >= max) {
      return `project max: ${running} of ${max} workers of ${projectKey} running or starting`
    }
  }
  return null
}

/** The project keys a Dispatch was started under (an attached agent counts under its worker's). */
export function projectKeysOfDispatch(db: OrchestrationDb, dispatchId: string): string[] {
  return db.db
    .prepare(
      `SELECT DISTINCT p.project_key FROM host_work_projects p
         JOIN host_work_needs n ON n.request_key = p.request_key WHERE n.dispatch_id = ?`
    )
    .all(dispatchId)
    .flatMap((row) => (typeof row.project_key === 'string' ? [row.project_key] : []))
}

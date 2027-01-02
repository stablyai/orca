import { historyPathClaimed } from '#shared/ai-vault/scanning/ai-vault-prior-worktree-paths'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { registeredSessionRoots } from '../../../ai-vault-search/scope/session-history-claimed-paths'
import { getAllWorktreeMetaForHost } from './worktree-host-meta-projection'

/** Retire only explicit links in the same save as a new owner, before that owner can disappear. */
export function retireClaimedHistoryLinks(state: PersistedState): boolean {
  const host = LOCAL_EXECUTION_HOST_ID
  let roots: Set<string> | undefined
  let changed = false
  for (const rows of [state.worktreeMeta, state.worktreeMetaByIdentity]) {
    if (!rows) {
      continue
    }
    for (const id in rows) {
      const meta = rows[id]
      if (!meta?.linkedSessionPaths?.length || (meta.hostId && meta.hostId !== host)) {
        continue
      }
      roots ??= registeredSessionRoots({
        executionHostId: host,
        repos: state.repos.filter((repo) => getRepoExecutionHostId(repo) === host),
        projectHostSetups: state.projectHostSetups.filter(
          (setup) => normalizeExecutionHostId(setup.hostId) === host
        ),
        worktreeMeta: getAllWorktreeMetaForHost({ state }, host),
        readFolderHostState: () => state
      })
      const claims = roots
      const kept = meta.linkedSessionPaths.filter((path) => !historyPathClaimed(claims, path))
      if (kept.length !== meta.linkedSessionPaths.length) {
        rows[id] = { ...meta, linkedSessionPaths: kept.length ? kept : undefined }
        changed = true
      }
    }
  }
  return changed
}

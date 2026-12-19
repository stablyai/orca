import { rebasePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { rebaseFileUriInsideRoot, rebaseWorktreeMetaPaths } from './worktree-meta-path-rebase'
import { rebaseOpenFileSessionPaths } from './worktree-open-file-path-rebase'

export { rebaseFileUriInsideRoot, rebaseWorktreeMetaPaths }

function mapSessionRows<T>(
  buckets: Readonly<Record<string, T[]>> | undefined,
  keys: readonly string[],
  map: (row: T) => T
): Record<string, T[]> | undefined {
  let next: Record<string, T[]> | undefined
  for (const key of keys) {
    const rows = buckets?.[key]
    if (!rows) {
      continue
    }
    const mapped = rows.map(map)
    if (mapped.some((row, i) => row !== rows[i])) {
      next ??= { ...buckets }
      next[key] = mapped
    }
  }
  return next
}

/** Pure transform, published with the host-scoped session identity migration. */
export function rebaseWorkspaceSessionPathsForWorktree(
  session: WorkspaceSessionState,
  worktreeId: string,
  oldRoot: string,
  newRoot: string,
  oldWorktreeId: string
): WorkspaceSessionState | null {
  const keys = [worktreeId, worktreeWorkspaceKey(worktreeId)]
  const tabsByWorktree = mapSessionRows(session.tabsByWorktree, keys, (tab) => {
    const startupCwd = tab.startupCwd && rebasePathInsideRoot(tab.startupCwd, oldRoot, newRoot)
    return startupCwd && startupCwd !== tab.startupCwd ? { ...tab, startupCwd } : tab
  })
  const rebaseUrl = <T extends { url: string }>(row: T): T => {
    const url = rebaseFileUriInsideRoot(row.url, oldRoot, newRoot)
    return url ? { ...row, url } : row
  }
  const browserTabsByWorktree = mapSessionRows(session.browserTabsByWorktree, keys, rebaseUrl)
  const browserPagesByWorkspace = mapSessionRows(
    session.browserPagesByWorkspace,
    Object.keys(session.browserPagesByWorkspace ?? {}),
    (page) => (page.worktreeId === worktreeId ? rebaseUrl(page) : page)
  )
  const paths = {
    ...rebaseOpenFileSessionPaths(session, keys, oldRoot, newRoot, {
      from: oldWorktreeId,
      to: worktreeId
    }),
    ...(tabsByWorktree && { tabsByWorktree }),
    ...(browserTabsByWorktree && { browserTabsByWorktree }),
    ...(browserPagesByWorkspace && { browserPagesByWorkspace })
  }
  return Object.keys(paths).length > 0 ? { ...session, ...paths } : null
}

// Synchronous reads of the moved-chat record for runtime paths that once found a moved project by its retained row.
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import {
  isLocalWslMoveRow,
  isWslMoveFenceReadable,
  wslMoveHostDistro,
  wslMoveProjectRefForWorkspace,
  type WslMoveProjectRef
} from '../quiescence/wsl-move-scope-guard'

// The record as last read or written; empty until the startup load or the first listing.
let known: readonly WslMovedProject[] = []

export function rememberWslMovedChatRecord(projects: readonly WslMovedProject[]): void {
  known = projects
}

type RowStore = {
  getRepos: () => readonly {
    id: string
    connectionId?: string | null
    executionHostId?: string | null
  }[]
  getFolderWorkspaces?: () => readonly {
    id: string
    connectionId?: string | null
    executionHostId?: string | null
  }[]
}

/**
 * The recorded moved project `ref` names once its retained local row is gone; null while that row
 * exists, so every reader keeps resolving through the row exactly as before. Same journal rule as
 * the listing: a readable journal must still name the project host-owned.
 */
export function rowlessWslMovedProject(
  store: RowStore | null | undefined,
  ref: WslMoveProjectRef | null
): WslMovedProject | null {
  if (!ref || known.length === 0) {
    return null
  }
  const kind = 'repoId' in ref ? 'repo' : 'folder'
  const id = 'repoId' in ref ? ref.repoId : ref.folderWorkspaceId
  const project = known.find((entry) => entry.kind === kind && entry.id === id)
  if (!project || (isWslMoveFenceReadable() && wslMoveHostDistro(ref) === null)) {
    return null
  }
  const rows = kind === 'repo' ? (store?.getRepos() ?? []) : (store?.getFolderWorkspaces?.() ?? [])
  return rows.some((row) => row.id === id && isLocalWslMoveRow(row)) ? null : project
}

/** `rowlessWslMovedProject` for a workspace key or worktree id, as session readers hold them. */
export function rowlessWslMovedProjectForWorkspace(
  store: RowStore | null | undefined,
  workspaceId: string
): WslMovedProject | null {
  return rowlessWslMovedProject(store, wslMoveProjectRefForWorkspace(workspaceId))
}

/** `repos`' ids plus every recorded moved repo whose retained row is gone. */
export function withRowlessWslMovedRepoIds(
  store: RowStore | null | undefined,
  repos: readonly { id: string }[]
): Set<string> {
  const ids = new Set(repos.map((repo) => repo.id))
  for (const project of known) {
    if (project.kind === 'repo' && rowlessWslMovedProject(store, { repoId: project.id })) {
      ids.add(project.id)
    }
  }
  return ids
}

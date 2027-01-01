import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { Worktree } from '#shared/worktree/types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { resolveQualifiedFolderWorkspaceResult } from '#shared/folder-workspaces/folder-workspace-execution-host'
import { isWorktreeRetiredByRemoval } from '#shared/worktree/removal/removal-visibility'

type RunCatalog = Pick<AppState, 'worktreesByRepo' | 'folderWorkspaces' | 'projectGroups' | 'repos'>

const worktreeIndexes = new WeakMap<RunCatalog['worktreesByRepo'], Map<string, Worktree[]>>()
const folderIndexes = new WeakMap<
  RunCatalog['folderWorkspaces'],
  Map<string, RunCatalog['folderWorkspaces']>
>()

// Runs can predate an ID change. Keep live collisions for the host and pane checks; activation rejects retired rows.
function indexWorktrees(buckets: RunCatalog['worktreesByRepo']): Map<string, Worktree[]> {
  const index = new Map<string, Worktree[]>()
  for (const rows of Object.values(buckets)) {
    for (const row of rows) {
      if (isWorktreeRetiredByRemoval(row)) {
        continue
      }
      const ids = row.priorWorktreeIds?.length
        ? new Set([row.id, ...row.priorWorktreeIds])
        : [row.id]
      for (const id of ids) {
        const matches = index.get(id)
        if (matches) {
          matches.push(row)
        } else {
          index.set(id, [row])
        }
      }
    }
  }
  return index
}

export function automationRunWorkspaceCandidates(
  state: RunCatalog,
  workspaceId: string | null | undefined
): readonly Worktree[] {
  if (!workspaceId) {
    return []
  }
  const buckets = selectWorktreesByRepo(state)
  let worktrees = worktreeIndexes.get(buckets)
  if (!worktrees) {
    worktrees = indexWorktrees(buckets)
    worktreeIndexes.set(buckets, worktrees)
  }
  const matches = worktrees.get(workspaceId) ?? []
  const folders = selectFolderWorkspaces(state)
  let byKey = folderIndexes.get(folders)
  if (!byKey) {
    byKey = Map.groupBy(folders, (folder) => folderWorkspaceKey(folder.id))
    folderIndexes.set(folders, byKey)
  }
  const copies = byKey.get(workspaceId)
  if (!copies) {
    return matches
  }
  const candidates = [...matches]
  for (const workspace of copies) {
    const result = resolveQualifiedFolderWorkspaceResult(
      { repos: state.repos, projectGroups: state.projectGroups, folderWorkspaces: [workspace] },
      workspace.id
    )
    if (result.kind === 'selected') {
      candidates.push(getFolderWorkspaceWorktree(workspace, result.value))
    }
  }
  return candidates
}

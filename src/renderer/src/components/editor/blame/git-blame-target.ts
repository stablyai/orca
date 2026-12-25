import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { getEditorFileReadContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { getFolderFileConnectionOwnerFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  normalizeRelativePath,
  relativePathInsideRoot
} from '../../../../../shared/file-access/cross-platform-path'
import { stagedRenameSource } from '../../../../../shared/git/status/git-status-staged-rename-source'

export type GitBlameTarget = { git: RuntimeGitContext; relativePath: string }

/**
 * The repo that owns the file. Folder workspaces resolve the child repo, so git runs against a
 * registered repo root and its HEAD signal is the child's worktree id.
 */
export function resolveGitBlameTarget(state: AppState, file: OpenFile): GitBlameTarget | null {
  const scope = parseWorkspaceKey(file.worktreeId)
  const stagedDiffOldPath =
    file.mode === 'diff' && file.diffSource === 'staged' ? file.branchOldPath : undefined
  try {
    if (scope?.type !== 'folder') {
      const worktreePath = file.filePath.slice(
        0,
        file.filePath.length - file.relativePath.length - 1
      )
      const { target, connectionId } = getEditorFileReadContext(state, file, worktreePath)
      return {
        git: { target, worktreeId: file.worktreeId, worktreePath, connectionId },
        relativePath:
          stagedDiffOldPath ??
          stagedRenameOldPath(state, file.worktreeId, file.relativePath, file.filePath) ??
          file.relativePath
      }
    }
    const repo = getFolderFileConnectionOwnerFromState(
      state,
      scope.folderWorkspaceId,
      file.filePath
    )?.repo
    // Why: the root can be spelled differently from the file path, so compare segments, not length.
    const relativePath = repo && relativePathInsideRoot(repo.path, file.filePath)
    if (!repo || !relativePath) {
      return null
    }
    const { target, connectionId } = getEditorFileReadContext(state, file, repo.path)
    const worktreeId =
      selectWorktreesByRepo(state)[repo.id]?.find((worktree) => worktree.path === repo.path)?.id ??
      null
    // Remote calls address the repo by worktree id; without one only the local route works.
    if (!worktreeId && target.kind !== 'local') {
      return null
    }
    // The child repo's status is keyed by its own worktree id and repo-relative paths.
    const renamedFrom =
      (stagedDiffOldPath &&
        relativePathInsideRoot(
          repo.path,
          file.filePath.slice(0, file.filePath.length - file.relativePath.length) +
            stagedDiffOldPath
        )) ||
      (worktreeId && stagedRenameOldPath(state, worktreeId, relativePath, file.filePath))
    return {
      git: { target, worktreeId, worktreePath: repo.path, connectionId },
      relativePath: renamedFrom || relativePath
    }
  } catch {
    // The file's owner is unresolved or changed; blame stays hidden.
    return null
  }
}

/** A staged rename's HEAD blob lives at its old path, whichever view shows the new one. */
function stagedRenameOldPath(
  state: AppState,
  statusKey: string,
  relativePath: string,
  filePath: string
): string | undefined {
  const heldPath = normalizeRelativePath(relativePath, filePath)
  return stagedRenameSource(
    state.gitStatusByWorktree[statusKey]?.find(
      (entry) => entry.area === 'staged' && entry.path === heldPath
    )
  )
}

/** Blame is measured against HEAD, so only views whose Modified text descends from HEAD show it. */
export function showsHeadBlame(file: OpenFile): boolean {
  return (
    file.mode === 'edit' ||
    (file.mode === 'diff' && (file.diffSource === 'unstaged' || file.diffSource === 'staged'))
  )
}

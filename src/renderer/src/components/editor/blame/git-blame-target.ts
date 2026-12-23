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
import type { GitStatusEntry } from '../../../../../shared/git/status/git-status-types'
import { joinGitFilePath } from '@/lib/path'
import { canUseChangesModeForFile } from '../view-mode/editor-panel-file-mode'
import type { DiffSection } from '../diff/sections/diff-section-types'

export type GitBlameTarget = { git: RuntimeGitContext; relativePath: string }

/** One file of a combined diff tab. */
export type GitBlameSection = Pick<DiffSection, 'path' | 'oldPath' | 'area'>

export type GitBlameSubject = {
  /** The tab, pointed at the path to blame at HEAD. */
  file: OpenFile
  /** False for a branch diff, whose text is committed: a line HEAD lacks isn't an uncommitted edit. */
  hasUncommittedText: boolean
}

/**
 * What to blame for a tab, or for one section of a combined diff; null when blame doesn't apply.
 * A single-file diff passes `statusEntries`, since its tab may not know it shows a staged rename.
 */
export function resolveGitBlameSubject(
  file: OpenFile,
  section?: GitBlameSection,
  statusEntries?: readonly GitStatusEntry[]
): GitBlameSubject | null {
  // A commit diff shows an older version of the file, which blame at HEAD can't describe.
  const canBlame =
    file.mode === 'edit'
      ? canUseChangesModeForFile(file)
      : file.mode === 'diff' &&
        file.diffSource !== 'commit' &&
        file.diffSource !== 'combined-commit'
  if (!canBlame) {
    return null
  }
  const hasUncommittedText = section ? section.area !== undefined : file.diffSource !== 'branch'
  const root = section
    ? file.filePath
    : file.filePath.slice(0, file.filePath.length - file.relativePath.length - 1)
  // HEAD still has an uncommitted rename under its old path.
  const oldPath = section
    ? section.oldPath
    : (file.branchOldPath ?? findStagedRenameSource(file, statusEntries))
  const relativePath = (hasUncommittedText ? oldPath : undefined) ?? section?.path
  return {
    file: relativePath
      ? { ...file, filePath: joinGitFilePath(root, relativePath), relativePath }
      : file,
    hasUncommittedText
  }
}

function findStagedRenameSource(
  file: OpenFile,
  statusEntries: readonly GitStatusEntry[] | undefined
): string | undefined {
  const path = normalizeRelativePath(file.relativePath, file.filePath)
  return stagedRenameSource(
    statusEntries?.find((entry) => entry.area === 'staged' && entry.path === path)
  )
}

/**
 * The repo that owns the file. Folder workspaces resolve the child repo, so git runs against a
 * registered repo root and its HEAD signal is the child's worktree id.
 */
export function resolveGitBlameTarget(state: AppState, file: OpenFile): GitBlameTarget | null {
  const scope = parseWorkspaceKey(file.worktreeId)
  try {
    if (scope?.type !== 'folder') {
      const worktreePath = file.filePath.slice(
        0,
        file.filePath.length - file.relativePath.length - 1
      )
      const { target, connectionId } = getEditorFileReadContext(state, file, worktreePath)
      return {
        git: { target, worktreeId: file.worktreeId, worktreePath, connectionId },
        relativePath: file.relativePath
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
    return {
      git: { target, worktreeId, worktreePath: repo.path, connectionId },
      relativePath
    }
  } catch {
    // The file's owner is unresolved or changed; blame stays hidden.
    return null
  }
}

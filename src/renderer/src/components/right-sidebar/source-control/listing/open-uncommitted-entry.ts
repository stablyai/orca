import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { stagedRenameSource } from '../../../../../../shared/git/status/git-status-staged-rename-source'
import type { AppState } from '@/store/types'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { joinGitFilePath } from '@/lib/path'

export function openUncommittedEntry(
  state: Pick<AppState, 'trackConflictPath' | 'openConflictFile' | 'openFile' | 'openDiff'>,
  worktreeId: string,
  worktreePath: string,
  entry: GitStatusEntry,
  options: Parameters<AppState['openDiff']>[5] = {}
): void {
  const language = detectLanguage(entry.path)
  // Parent conflict tracking cannot resolve files inside a submodule.
  if (entry.conflictKind && entry.conflictStatus && !entry.submoduleRoot) {
    if (entry.conflictStatus === 'unresolved') {
      state.trackConflictPath(worktreeId, entry.path, entry.conflictKind)
    }
    state.openConflictFile(worktreeId, worktreePath, entry, language, options)
    return
  }
  const filePath = joinGitFilePath(worktreePath, entry.path)
  if (
    language === 'markdown' &&
    entry.area !== 'staged' &&
    (entry.status === 'added' || entry.status === 'untracked')
  ) {
    void state.openFile(
      {
        filePath,
        relativePath: entry.path,
        worktreeId,
        language,
        mode: 'edit',
        runtimeEnvironmentId: options.runtimeEnvironmentId
      },
      options
    )
    return
  }
  // An expanded submodule can show a committed rename, conflicted or not, under an unstaged gitlink.
  const oldPath =
    entry.submoduleRoot && (entry.status === 'renamed' || entry.conflictStatus)
      ? entry.oldPath
      : stagedRenameSource(entry)
  state.openDiff(worktreeId, filePath, entry.path, language, entry.area === 'staged', {
    ...options,
    stagedInSubmodule: entry.stagedInSubmodule,
    ...(oldPath === undefined ? {} : { oldPath })
  })
}

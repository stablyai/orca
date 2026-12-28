import { toast } from 'sonner'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import { stagedRenameSource } from '#shared/git/status/git-status-staged-rename-source'
import type { AppState } from '@/store/types'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { translate } from '@/i18n/i18n'
import { joinGitFilePath } from '@/lib/path'

export function openUncommittedEntry(
  state: Pick<AppState, 'trackConflictPath' | 'openConflictFile' | 'openFile' | 'openDiff'>,
  worktreeId: string,
  worktreePath: string,
  entry: GitStatusEntry,
  options: Parameters<AppState['openDiff']>[5] = {}
): void {
  const language = detectLanguage(entry.path)
  const filePath = joinGitFilePath(worktreePath, entry.path)
  const openDiff = (oldPath?: string) =>
    state.openDiff(worktreeId, filePath, entry.path, language, entry.area === 'staged', {
      ...options,
      stagedInSubmodule: entry.stagedInSubmodule,
      ...(oldPath === undefined ? {} : { oldPath })
    })

  // Parent conflict tracking cannot resolve files inside a submodule.
  if (entry.submoduleRoot && entry.conflictKind && entry.conflictStatus) {
    if (entry.status === 'deleted') {
      toast.info(
        translate(
          'auto.components.editor.ConflictComponents.da539359b6',
          'No working-tree file is available to edit for this conflict.'
        )
      )
    } else {
      openDiff(entry.oldPath)
    }
    return
  }
  if (entry.conflictKind && entry.conflictStatus) {
    if (entry.conflictStatus === 'unresolved') {
      state.trackConflictPath(worktreeId, entry.path, entry.conflictKind)
    }
    state.openConflictFile(worktreeId, worktreePath, entry, language, options)
    return
  }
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
  openDiff(
    entry.submoduleRoot && entry.status === 'renamed' ? entry.oldPath : stagedRenameSource(entry)
  )
}

import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type {
  MultiRepoFileChange,
  MultiRepoRepositoryStatus
} from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import type { AppState } from '@/store/types'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { joinPath } from '@/lib/path'

export function openUncommittedEntry(
  state: Pick<AppState, 'trackConflictPath' | 'openConflictFile' | 'openFile' | 'openDiff'>,
  worktreeId: string,
  worktreePath: string,
  entry: GitStatusEntry,
  options: Parameters<AppState['openDiff']>[5] = {}
): void {
  const language = detectLanguage(entry.path)
  if (entry.conflictKind && entry.conflictStatus) {
    if (entry.conflictStatus === 'unresolved') {
      state.trackConflictPath(worktreeId, entry.path, entry.conflictKind)
    }
    state.openConflictFile(worktreeId, worktreePath, entry, language, options)
    return
  }
  const filePath = joinPath(worktreePath, entry.path)
  if (
    language === 'markdown' &&
    entry.area !== 'staged' &&
    (entry.status === 'added' || entry.status === 'untracked')
  ) {
    state.openFile(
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
  state.openDiff(worktreeId, filePath, entry.path, language, entry.area === 'staged', {
    ...options,
    ...(entry.area === 'staged' && entry.status === 'renamed' ? { oldPath: entry.oldPath } : {})
  })
}

export function openMultiRepoFileChange(
  state: Pick<AppState, 'trackConflictPath' | 'openConflictFile' | 'openFile' | 'openDiff'>,
  worktreeId: string,
  repository: Pick<MultiRepoRepositoryStatus, 'rootPath' | 'relativePath'>,
  change: MultiRepoFileChange,
  options: Parameters<AppState['openDiff']>[5] = {}
): void {
  const area: GitStatusEntry['area'] = change.untracked
    ? 'untracked'
    : change.unstaged
      ? 'unstaged'
      : 'staged'
  const statusLetter = area === 'staged' ? change.indexStatus : change.worktreeStatus
  let status: GitStatusEntry['status'] = change.untracked ? 'untracked' : 'modified'
  if (!change.untracked) {
    switch (statusLetter) {
      case 'D':
        status = 'deleted'
        break
      case 'A':
        status = 'added'
        break
      case 'R':
        status = 'renamed'
        break
      case 'C':
        status = 'copied'
        break
    }
  }
  const openOptions = { ...options, editorIdScope: repository.relativePath }
  openUncommittedEntry(
    state,
    worktreeId,
    repository.rootPath,
    { path: change.path, status, area, ...(change.oldPath ? { oldPath: change.oldPath } : {}) },
    openOptions
  )
}

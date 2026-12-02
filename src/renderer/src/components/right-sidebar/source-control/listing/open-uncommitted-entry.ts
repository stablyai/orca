import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { AppState } from '@/store/types'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { joinPath } from '@/lib/path'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { NON_ASCII } from '../../../../../../shared/quick-open/quick-open-path-search'
import { resolveListedGitFilePath } from './listed-git-file-path'

export async function openUncommittedEntry(
  state: AppState,
  worktreeId: string,
  worktreePath: string,
  entry: GitStatusEntry,
  options: Parameters<AppState['openDiff']>[5] = {},
  stillWanted: () => boolean = () => true
): Promise<void> {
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
    const relativePath =
      NON_ASCII.test(entry.path) &&
      typeof navigator !== 'undefined' &&
      navigator.userAgent.includes('Mac') &&
      !isPairedWebClientWindow() &&
      (options.runtimeEnvironmentId === null ||
        (options.runtimeEnvironmentId === undefined &&
          !state.settings?.activeRuntimeEnvironmentId)) &&
      (options.executionHostId === undefined || options.executionHostId === 'local') &&
      getConnectionIdForFileFromState(state, worktreeId, filePath) === null
        ? await resolveListedGitFilePath(window.api.fs, worktreePath, entry.path)
        : entry.path
    if (!stillWanted()) {
      return
    }
    state.openFile(
      {
        filePath: joinPath(worktreePath, relativePath),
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

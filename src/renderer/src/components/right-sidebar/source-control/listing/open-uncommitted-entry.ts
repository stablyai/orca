import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { AppState } from '@/store/types'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { joinPath } from '@/lib/path'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { captureDeferredEditorOpen } from '@/lib/editor/file-operations/deferred-file-open'
import { getFileExplorerOperationOwnerFromState } from '../../file-explorer/navigation/file-explorer-operation-owner'
import { NON_ASCII } from '../../../../../../shared/quick-open/quick-open-path-search'
import { isLocalWorktreeEdit, resolveListedGitFilePath } from './listed-git-file-path'

export async function openUncommittedEntry(
  getState: () => AppState,
  worktreeId: string,
  worktreePath: string,
  entry: GitStatusEntry,
  options: Parameters<AppState['openDiff']>[5] = {},
  stillWanted: () => boolean = () => true
): Promise<void> {
  const state = getState()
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
    let openPath = filePath
    let openOptions = options
    const isLocal = (current: AppState) =>
      getFileExplorerOperationOwnerFromState(current, worktreeId, options.executionHostId).kind ===
      'local'
    const isOpen = (current: AppState) =>
      current.openFiles.some(
        (file) => file.filePath === filePath && isLocalWorktreeEdit(file, worktreeId)
      )
    if (
      NON_ASCII.test(entry.path) &&
      typeof navigator !== 'undefined' &&
      navigator.userAgent.includes('Mac') &&
      !isPairedWebClientWindow() &&
      (options.runtimeEnvironmentId === null ||
        (options.runtimeEnvironmentId === undefined &&
          !state.settings?.activeRuntimeEnvironmentId)) &&
      isLocal(state) &&
      !isOpen(state)
    ) {
      const resolvePlacement = captureDeferredEditorOpen(state, worktreeId, options)
      const relativePath = await resolveListedGitFilePath(window.api.fs, worktreePath, entry.path)
      const latest = getState()
      const placement = resolvePlacement(latest)
      if (!placement || !stillWanted() || !isLocal(latest)) {
        return
      }
      openOptions = placement
      if (!isOpen(latest)) {
        openPath = joinPath(worktreePath, relativePath)
      }
    }
    state.openFile(
      {
        filePath: openPath,
        relativePath: entry.path,
        worktreeId,
        language,
        mode: 'edit',
        runtimeEnvironmentId: options.runtimeEnvironmentId
      },
      openOptions
    )
    return
  }
  state.openDiff(worktreeId, filePath, entry.path, language, entry.area === 'staged', {
    ...options,
    ...(entry.area === 'staged' && entry.status === 'renamed' ? { oldPath: entry.oldPath } : {})
  })
}

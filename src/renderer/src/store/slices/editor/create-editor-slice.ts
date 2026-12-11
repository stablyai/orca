import { createEditorViewState } from './presentation/editor-view-state'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { EditorLazyActions } from './editor-lazy-actions-impl'
import type { EditorSlice } from './types/editor-slice'
import { createEditorDraftState } from './buffers/editor-draft-state'
import { createRightSidebarState } from '../right-sidebar/right-sidebar-state'
import { createExplorerDirState } from './explorer/explorer-dir-state'
import { createOpenFileState } from './opening/open-file-state'
import { createOpenFileAction } from './opening/open-file-action'
import { createMarkdownPreviewActions } from './markdown/markdown-preview-actions'
import { createCloseFileAction } from './closing/close-file-action'
import { createRecentlyClosedEditorTabs } from './closing/recently-closed-editor-tabs'
import { createOpenFileMutations } from './opening/open-file-mutations'
import { createRestoredEditorOwner } from './hydration/restored-editor-owner'
import { createRekeyOpenFilesAction } from './file-ids/rekey-open-files-action'
import { createOpenUnstagedDiff } from './git/open-unstaged-diff'
import { createOpenHistoryDiff } from './git/open-history-diff'
import { createOpenCombinedDiff } from './git/open-combined-diff'
import { createOpenConflictFile } from './git/open-conflict-file'
import { createOpenConflictReview } from './git/open-conflict-review'
import { createEditorCursorLine } from './focus/editor-cursor-line'
import { createGitStatusActions } from './git/git-status-actions'
import { createGitRemoteStatus } from './git/git-remote-status'
import { createGitBranchCompareActions } from './git/git-branch-compare-actions'
import { createFileSearchActions } from './search/file-search-actions'
import { createEditorRevealFocusState } from './focus/editor-reveal-focus-state'
import { createHydrateEditorSession } from './hydration/hydrate-editor-session'
import { createEditorBufferIdentityActions } from './buffers/editor-buffer-identity-actions'

export const createEditorSlice: StateCreator<AppState, [], [], EditorSlice> = (set, get) => {
  let loaded: EditorLazyActions | null = null
  let pending: Promise<EditorLazyActions> | null = null

  const loadActions = (): Promise<EditorLazyActions> => {
    if (loaded) {
      return Promise.resolve(loaded)
    }
    if (!pending) {
      pending = import('./editor-lazy-actions-impl').then(({ createEditorLazyActions }) => {
        loaded = createEditorLazyActions(set, get)
        return loaded
      })
    }
    return pending
  }

  return {
    ...createEditorDraftState(set),
    ...createEditorViewState(set, get),
    ...createRightSidebarState(set, get),
    ...createExplorerDirState(set, get),
    ...createOpenFileState(set, get),
    ...createOpenFileAction(set, get),
    ...createMarkdownPreviewActions(set, get),
    openNewPluginFileInActiveWorkspace: async (...args) =>
      (await loadActions()).openNewPluginFileInActiveWorkspace(...args),
    openBlankFileInActiveWorkspace: async (...args) =>
      (await loadActions()).openBlankFileInActiveWorkspace(...args),
    ...createCloseFileAction(set, get),
    ...createRecentlyClosedEditorTabs(set, get),
    ...createOpenFileMutations(set, get),
    ...createRestoredEditorOwner(set, get),
    ...createRekeyOpenFilesAction(set, get),
    ...createOpenUnstagedDiff(set, get),
    ...createOpenHistoryDiff(set, get),
    ...createOpenCombinedDiff(set, get),
    ...createOpenConflictFile(set, get),
    ...createOpenConflictReview(set, get),
    openCheckRunDetails: (...args) => {
      if (loaded) {
        loaded.openCheckRunDetails(...args)
        return
      }
      void loadActions().then((actions) => actions.openCheckRunDetails(...args))
    },
    patchOpenCheckRunDetails: (...args) => {
      if (loaded) {
        loaded.patchOpenCheckRunDetails(...args)
        return
      }
      if (!get().openFiles.some((f) => f.mode === 'check-details')) {
        return
      }
      void loadActions().then((actions) => actions.patchOpenCheckRunDetails(...args))
    },
    reloadOpenCheckRunDetailsTab: async (...args) =>
      (await loadActions()).reloadOpenCheckRunDetailsTab(...args),
    ...createEditorCursorLine(set, get),
    ...createGitStatusActions(set, get),
    ...createGitRemoteStatus(set, get),
    pushBranch: async (...args) => (await loadActions()).pushBranch(...args),
    pullBranch: async (...args) => (await loadActions()).pullBranch(...args),
    fastForwardBranch: async (...args) => (await loadActions()).fastForwardBranch(...args),
    syncBranch: async (...args) => (await loadActions()).syncBranch(...args),
    rebaseFromBase: async (...args) => (await loadActions()).rebaseFromBase(...args),
    fetchBranch: async (...args) => (await loadActions()).fetchBranch(...args),
    ...createGitBranchCompareActions(set, get),
    ...createFileSearchActions(set, get),
    ...createEditorRevealFocusState(set, get),
    activateMarkdownLink: async (...args) => (await loadActions()).activateMarkdownLink(...args),
    ...createHydrateEditorSession(set, get),
    ...createEditorBufferIdentityActions(set, get)
  }
}

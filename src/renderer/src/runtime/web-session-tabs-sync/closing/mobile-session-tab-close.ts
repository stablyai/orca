import { useAppStore } from '../../../store/index'
import type { AppState } from '../../../store/types'
import {
  editorCloseTarget,
  editorTabNeedsSavePrompt
} from '@/store/slices/editor/tabs/editor-tab-close-target'
import { needsSavePromptOnClose } from '@/store/slices/editor/buffers/editor-buffer-close-rule'
import { runAfterEditorFramesFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { isBotChatTab } from '@/components/bots/workspaces/bot-workspace'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'

const EDITOR_SESSION_CONTENT_TYPES = new Set([
  'editor',
  'diff',
  'conflict-review',
  'check-details',
  'git-graph'
])

/** Answers whether closing the tab drops unsaved text, once custom editors handed theirs over. */
export function checkUnsavedTextOfSessionTab(
  tabId: string,
  answer: (holdsUnsavedText: boolean) => void
): void {
  const { file } = editorCloseTarget(useAppStore.getState(), tabId)
  runAfterEditorFramesFlush(useAppStore.getState(), file ? [file.id] : [], () => {
    const state = useAppStore.getState()
    const { tab } = editorCloseTarget(state, tabId)
    answer(tab ? editorTabNeedsSavePrompt(state, tab) : needsSavePromptOnClose(state, tabId))
  })
}

export function closeMobileSessionTabInStore(
  store: Pick<AppState, 'unifiedTabsByWorktree' | 'openFiles' | 'closeFile' | 'closeUnifiedTab'> &
    WorktreeRuntimeOwnerState,
  worktreeId: string,
  tabId: string
): boolean {
  const workspaceTabs = store.unifiedTabsByWorktree[worktreeId] ?? []
  if (
    workspaceTabs.some(
      (tab) => (tab.id === tabId || tab.entityId === tabId) && isBotChatTab(tab, store)
    )
  ) {
    return false
  }
  const exactTab = workspaceTabs.find((tab) => tab.id === tabId)
  if (exactTab) {
    return store.closeUnifiedTab(exactTab.id) !== null
  }
  const fileTabs = workspaceTabs.filter(
    (tab) => tab.entityId === tabId && EDITOR_SESSION_CONTENT_TYPES.has(tab.contentType)
  )
  if (fileTabs.length > 0) {
    let closed = false
    for (const tab of fileTabs) {
      if (store.closeUnifiedTab(tab.id) !== null) {
        closed = true
      }
    }
    return closed
  }

  const fallbackFile = store.openFiles.find(
    (file) => file.worktreeId === worktreeId && file.id === tabId
  )
  if (fallbackFile) {
    // Fallback openFiles tabs can outlive unified wrappers; mobile must close the source file too.
    store.closeFile(fallbackFile.id, { placementWorkspaceId: worktreeId })
    return true
  }

  return false
}

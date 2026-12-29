import { useAppStore } from '@/store/index'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { needsSavePromptOnClose } from '@/store/slices/editor/buffers/editor-buffer-close-rule'
import { isLastEditorBufferView } from '@/store/slices/editor/buffers/editor-buffer-views'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import {
  editorContentIsReferenced,
  editorPlacementIndex
} from '@/store/slices/editor/tabs/workspace-editor-files'
import {
  guardPinnedTabClose,
  resolvePinnedTabLabel
} from '@/store/slices/tabs/closing/pinned-tab-close-guard'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { hasPendingEditorBufferChange } from '@/store/slices/editor/buffers/editor-pending-flush'
import { discardEditorFileChangesAndClose } from '../save/flush/discard-editor-file-changes'

export type VimQuitKind = 'quit' | 'write-quit' | 'exit'

export type VimQuitView = { fileId: string; viewId?: string }

// A null message falls back to monaco-vim's "Not an editor command".
export type VimQuitResult = { message: string | null } | null

const NO_WRITE_SINCE_LAST_CHANGE = 'E37: No write since last change (add ! to override)'
const NOT_CLOSABLE: VimQuitResult = { message: null }

type AppState = ReturnType<typeof useAppStore.getState>

// The tab with this id, if it still shows this file as an editor.
function editorTabOf(
  state: Pick<AppState, 'unifiedTabsByWorktree'>,
  tabId: string,
  fileId: string
): Tab | null {
  const tab = editorPlacementIndex(state.unifiedTabsByWorktree).tabById.get(tabId)
  return tab?.entityId === fileId && isEditorTabContentType(tab.contentType) ? tab : null
}

// Tabs can sit outside their file's worktree (task workspace companions), so look across all of them.
function findVimQuitTab(
  state: Pick<AppState, 'unifiedTabsByWorktree'>,
  view: VimQuitView
): Tab | null {
  const tab = editorTabOf(state, view.viewId ?? view.fileId, view.fileId)
  if (tab || view.viewId !== undefined) {
    return tab
  }
  // Without a tab id (legacy panels), accept only an unambiguous owner.
  const index = editorPlacementIndex(state.unifiedTabsByWorktree)
  const owners = index.tabIdsByEntityId.get(view.fileId)
  return owners?.size === 1 ? (index.tabById.get([...owners][0]) ?? null) : null
}

// Another tab or view of the same buffer keeps its edits alive.
function closingLosesEdits(state: AppState, fileId: string, tabId: string): boolean {
  return (
    !editorContentIsReferenced(state, fileId, tabId) &&
    (needsSavePromptOnClose(state, fileId) ||
      (isLastEditorBufferView(state, fileId) && hasPendingEditorBufferChange(state, fileId)))
  )
}

function isModified(state: AppState, fileId: string): boolean {
  return (
    state.openFiles.some((file) => file.id === fileId && file.isDirty === true) ||
    hasPendingEditorBufferChange(state, fileId)
  )
}

export async function runVimQuit(
  view: VimQuitView,
  kind: VimQuitKind,
  force: boolean,
  save: () => Promise<boolean>
): Promise<VimQuitResult> {
  const issuing = findVimQuitTab(useAppStore.getState(), view)
  if (!issuing) {
    return NOT_CLOSABLE
  }
  const writes =
    kind === 'write-quit' || (kind === 'exit' && isModified(useAppStore.getState(), view.fileId))
  // A refused or failed save keeps the view open; the save path shows why.
  if (writes && !(await save())) {
    return null
  }
  // The save can outlive or rebind the issuing tab; never fall over to a sibling.
  const state = useAppStore.getState()
  const tab = editorTabOf(state, issuing.id, view.fileId)
  if (!tab) {
    return null
  }
  // Save-and-quit closes only once everything is written, even when another tab shows the file.
  if (writes && isModified(state, view.fileId)) {
    return { message: NO_WRITE_SINCE_LAST_CHANGE }
  }
  if (closingLosesEdits(state, view.fileId, tab.id)) {
    // Only :q! and ZQ discard.
    if (!force || kind !== 'quit') {
      return { message: NO_WRITE_SINCE_LAST_CHANGE }
    }
    // The close dialog's "Don't Save" path, behind the same pinned-tab prompt.
    guardPinnedTabClose({
      isPinned: tab.isPinned === true,
      tabLabel: resolvePinnedTabLabel(state, tab.worktreeId, tab.id),
      onClose: () => {
        const live = useAppStore.getState()
        // The prompt can outlive a rename that rebinds this tab to another file.
        if (!editorTabOf(live, tab.id, view.fileId)) {
          return
        }
        // A tab opened while the pin prompt was up can share this buffer; it keeps the edits.
        if (editorContentIsReferenced(live, view.fileId, tab.id)) {
          live.closeUnifiedTab(tab.id)
          return
        }
        void discardEditorFileChangesAndClose(view.fileId, tab.id)
      }
    })
    return null
  }
  dispatchWorkspaceTabCommand({
    type: 'close',
    target: { kind: 'tab', worktreeId: tab.worktreeId, tabId: tab.id }
  })
  return null
}

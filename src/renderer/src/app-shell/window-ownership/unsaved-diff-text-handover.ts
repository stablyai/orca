import { canAutoSaveOpenFile } from '@/lib/editor/autosave/editor-autosave'
import { getOpenFileExecutionHostId } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { editorViewPlacement } from '@/store/slices/editor/tabs/editor-view-placement'
import { editorPlacementIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStore } from '@/store/index'
import {
  diffTextPlace,
  hasUnsavedViewAllText,
  viewAllTextPlaces,
  type TypedText,
  type TypedTextPlace
} from './typed-diff-text'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'

type HandedText = {
  readonly place: TypedTextPlace
  readonly typed: TypedText
  readonly editId: string
  readonly editDiskSignature: string | undefined
  readonly workspace: WorkspaceIdentity
}

/** A bare key names no host: it means every copy. */
function isFileOnHostOf(workspace: WorkspaceIdentity, file: OpenFile): boolean {
  const hostId = getExecutionHostIdFromWorktreeHostIdentity(workspace)
  return (
    hostId === undefined ||
    hostId === getOpenFileExecutionHostId(file) ||
    // A server's own SSH workspace is named after the server.
    Boolean(
      file.runtimeEnvironmentId && hostId === toRuntimeExecutionHostId(file.runtimeEnvironmentId)
    )
  )
}

/** Main keeps the unsaved text of edit tabs only: a moving diff hands its own to one. */
export function createUnsavedDiffTextHandover() {
  const handedByTransferId = new Map<string, readonly HandedText[]>()
  /** Also tabs without unsaved text: one may be typed in until the move. */
  const viewAllTabIdsByTransferId = new Map<string, readonly string[]>()

  /** False when the text has no edit tab to go to. */
  async function handTextToEditTab(
    transferId: string,
    place: TypedTextPlace,
    tab: Tab | undefined,
    workspace: WorkspaceIdentity
  ): Promise<boolean> {
    const { diff } = place
    const { filePath, relativePath, language } = place.file
    const { worktreeId, runtimeEnvironmentId } = diff
    const { targetGroupId, executionHostId } = editorViewPlacement(
      useAppStore.getState(),
      diff,
      tab?.id
    )
    // In the file's own workspace, also for a diff shown in a folder: the session saves its text there.
    const editId = await useAppStore.getState().openFile(
      { filePath, relativePath, worktreeId, language, runtimeEnvironmentId, mode: 'edit' },
      {
        targetGroupId,
        executionHostId,
        preview: false,
        selection: 'none',
        requireShownForResult: true
      }
    )
    const handed = handedByTransferId.get(transferId)
    // The move ended meanwhile.
    if (!handed) {
      return false
    }
    const state = useAppStore.getState()
    const editTab = state.openFiles.find((file) => file.id === editId)
    const typed = place.read()
    if (!typed) {
      return true
    }
    // A CSV preview or read-only tab refuses text.
    if (
      !editTab ||
      !canAutoSaveOpenFile(editTab) ||
      getOpenFileExecutionHostId(editTab) !== getOpenFileExecutionHostId(diff)
    ) {
      return false
    }
    if (editTab.isDirty) {
      if (state.editorDrafts[editTab.id] !== typed.text) {
        return false
      }
      typed.clear()
      return true
    }
    state.setLastKnownDiskSignature(editTab.id, typed.diskSignature)
    state.setEditorDraft(editTab.id, typed.text)
    state.markFileDirty(editTab.id, true)
    typed.clear()
    handedByTransferId.set(transferId, [
      ...handed,
      {
        place,
        typed,
        editId: editTab.id,
        editDiskSignature: editTab.lastKnownDiskSignature,
        workspace
      }
    ])
    return true
  }

  return {
    handOver(
      transferId: string,
      workspaces: readonly WorkspaceIdentity[],
      isInScope: (tab: Tab) => boolean
    ): Promise<boolean>[] {
      const { openFiles, unifiedTabsByWorktree } = useAppStore.getState()
      const { tabIdsByEntityId, tabById, workspaceByTabId } =
        editorPlacementIndex(unifiedTabsByWorktree)
      const movingWorkspaceOf = (workspaceKey: string | undefined, file: OpenFile) =>
        workspaces.find(
          (workspace) =>
            getWorktreeIdFromHostIdentity(workspace) === workspaceKey &&
            // A folder shows files of other hosts.
            (workspaceKey !== file.worktreeId || isFileOnHostOf(workspace, file))
        )
      const leaving = openFiles.flatMap((file) => {
        if (file.mode !== 'diff' || !file.isDirty || !canAutoSaveOpenFile(file)) {
          return []
        }
        const tabs = [...(tabIdsByEntityId.get(file.id) ?? [])].flatMap(
          (id) => tabById.get(id) ?? []
        )
        const moving =
          tabs.length > 0
            ? tabs.map((tab) =>
                isInScope(tab) ? movingWorkspaceOf(workspaceByTabId.get(tab.id), file) : undefined
              )
            : [movingWorkspaceOf(file.worktreeId, file)]
        const [workspace] = moving
        // A diff that also stays here keeps its text.
        return workspace && moving.every(Boolean)
          ? [{ place: diffTextPlace(file), tab: tabs[0], workspace }]
          : []
      })
      // Each tab of View all has text of its own.
      const viewAllTabs = openFiles
        .filter((file) => file.mode === 'diff' && !canAutoSaveOpenFile(file))
        .flatMap((file) =>
          [...(tabIdsByEntityId.get(file.id) ?? [])].flatMap((tabId) => {
            const tab = tabById.get(tabId)
            const workspace =
              tab && isInScope(tab)
                ? movingWorkspaceOf(workspaceByTabId.get(tabId), file)
                : undefined
            return tab && workspace ? [{ file, tab, workspace }] : []
          })
        )
      viewAllTabIdsByTransferId.set(
        transferId,
        viewAllTabs.map(({ tab }) => tab.id)
      )
      const leavingInViewAll = viewAllTabs.flatMap(({ file, tab, workspace }) =>
        viewAllTextPlaces(file, tab.id).map((place) => ({ place, tab, workspace }))
      )
      const texts = [...leaving, ...leavingInViewAll]
      if (texts.length > 0) {
        handedByTransferId.set(transferId, [])
      }
      return texts.map(({ place, tab, workspace }) =>
        handTextToEditTab(transferId, place, tab, workspace)
      )
    },

    /** Typed after the handover, so the saved session does not have it. */
    hasNewText(transferId: string): boolean {
      return (
        (handedByTransferId.get(transferId) ?? []).some(({ place }) => place.read()) ||
        (viewAllTabIdsByTransferId.get(transferId) ?? []).some(hasUnsavedViewAllText)
      )
    },

    /** The move did not happen: each diff shows its text again, unless either tab was edited or saved since. */
    takeBack(transferId: string): void {
      const handed = handedByTransferId.get(transferId) ?? []
      handedByTransferId.delete(transferId)
      viewAllTabIdsByTransferId.delete(transferId)
      for (const { typed, editId, editDiskSignature } of handed) {
        const state = useAppStore.getState()
        if (state.editorDrafts[editId] !== typed.text || !typed.giveBack()) {
          continue
        }
        state.clearEditorDraft(editId)
        state.markFileDirty(editId, false)
        state.setLastKnownDiskSignature(editId, editDiskSignature)
      }
    },

    /** These workspaces have moved. */
    settle(workspaces: readonly WorkspaceIdentity[]): void {
      for (const [transferId, handed] of handedByTransferId) {
        const left = handed.filter((entry) => !workspaces.includes(entry.workspace))
        if (left.length < handed.length) {
          handedByTransferId.set(transferId, left)
        }
        if (left.length === 0 && handed.length > 0) {
          handedByTransferId.delete(transferId)
        }
      }
    }
  }
}

import { canAutoSaveOpenFile } from '@/lib/editor/autosave/editor-autosave'
import { getOpenFileExecutionHostId } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { editorViewPlacement } from '@/store/slices/editor/tabs/editor-view-placement'
import { editorPlacementIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStore } from '@/store/index'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'

type HandedText = {
  readonly diffId: string
  readonly editId: string
  readonly text: string
  readonly diffDiskSignature: string | undefined
  readonly editDiskSignature: string | undefined
  readonly workspace: WorkspaceIdentity
}

/** A bare key names no host: it means every copy. */
export function isFileOnHostOf(workspace: WorkspaceIdentity, file: OpenFile): boolean {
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

  /** False when the text has no edit tab to go to. */
  async function handTextToEditTab(
    transferId: string,
    diff: OpenFile,
    tab: Tab | undefined,
    workspace: WorkspaceIdentity
  ): Promise<boolean> {
    const { filePath, relativePath, worktreeId, language, runtimeEnvironmentId } = diff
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
    const text = state.editorDrafts[diff.id]
    if (text === undefined) {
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
      return state.editorDrafts[editTab.id] === text
    }
    // A save that ended during the open has moved the baseline.
    const liveDiff = state.openFiles.find((file) => file.id === diff.id) ?? diff
    state.setLastKnownDiskSignature(editTab.id, liveDiff.lastKnownDiskSignature)
    state.setEditorDraft(editTab.id, text)
    state.markFileDirty(editTab.id, true)
    state.clearEditorDraft(diff.id)
    state.markFileDirty(diff.id, false)
    handedByTransferId.set(transferId, [
      ...handed,
      {
        diffId: diff.id,
        editId: editTab.id,
        text,
        diffDiskSignature: liveDiff.lastKnownDiskSignature,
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
        return workspace && moving.every(Boolean) ? [{ file, tab: tabs[0], workspace }] : []
      })
      if (leaving.length > 0) {
        handedByTransferId.set(transferId, [])
      }
      return leaving.map(({ file, tab, workspace }) =>
        handTextToEditTab(transferId, file, tab, workspace)
      )
    },

    /** Typed after the handover, so the saved session does not have it. */
    hasNewText(transferId: string): boolean {
      const { editorDrafts } = useAppStore.getState()
      return (handedByTransferId.get(transferId) ?? []).some(
        ({ diffId }) => editorDrafts[diffId] !== undefined
      )
    },

    /** The move did not happen: each diff shows its text again, unless either tab was edited or saved since. */
    takeBack(transferId: string): void {
      const handed = handedByTransferId.get(transferId) ?? []
      handedByTransferId.delete(transferId)
      for (const { diffId, editId, text, diffDiskSignature, editDiskSignature } of handed) {
        const state = useAppStore.getState()
        const diff = state.openFiles.find((file) => file.id === diffId)
        if (
          state.editorDrafts[editId] !== text ||
          state.editorDrafts[diffId] !== undefined ||
          !diff ||
          diff.lastKnownDiskSignature !== diffDiskSignature
        ) {
          continue
        }
        state.setEditorDraft(diffId, text)
        state.markFileDirty(diffId, true)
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

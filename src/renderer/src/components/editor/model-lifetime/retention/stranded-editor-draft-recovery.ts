import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import type { ClosedUnsavedFile } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { sameEditorFile } from '../../../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { unsavedTextOfTab } from '@/runtime/workspace-layout/server/held-draft-entries'
import { recoveredDraftPatches } from '@/runtime/workspace-layout/server/pure-client-desktop-overlay-diff'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { subscribeSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { reopenClosedUnsavedFiles } from './closed-unsaved-files-toast'
import {
  getWindowOwnershipSnapshot,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  noteDraftsFromBeforeWindowChange,
  strandedDraftWorkspace
} from './stranded-draft-workspace'

let moving = false
let rerunRequested = false
let subscribed = false
/** Where each draft would open, as of the last move: catalog and status changes that move none retry nothing. */
let lastWorkspaces = ''

/** From startup on, moves drafts no tab holds into dirty untitled tabs of their own workspace, or the active one when that is gone, the common hot-exit pattern; failures stay stranded and retry when a workspace, a host connection or the drafts change. */
export function recoverStrandedEditorDrafts(): void {
  const { strandedEditorDrafts, workspaceSessionReady } = useAppStore.getState()
  if (!workspaceSessionReady) {
    // A second window reads its workspaces again once ready; text opened before that would open twice.
    noteDraftsFromBeforeWindowChange(
      strandedEditorDrafts,
      { claims: [], ownerByWorkspace: {} },
      getWindowOwnershipSnapshot()
    )
  }
  void moveStrandedDrafts()
  if (!subscribed) {
    subscribed = true
    let ownership = getWindowOwnershipSnapshot()
    subscribeWindowOwnershipSnapshot(() => {
      const state = useAppStore.getState()
      const previous = ownership
      ownership = getWindowOwnershipSnapshot()
      noteDraftsFromBeforeWindowChange(state.strandedEditorDrafts, previous, ownership)
      if (draftWorkspaces(state) !== lastWorkspaces) {
        void moveStrandedDrafts()
      }
    })
    subscribeSharedBotHosts(() => {
      if (draftWorkspaces(useAppStore.getState()) !== lastWorkspaces) {
        void moveStrandedDrafts()
      }
    })
    useAppStore.subscribe((state, prev) => {
      if (Object.keys(state.strandedEditorDrafts).length === 0) {
        return
      }
      if (
        state.strandedEditorDrafts !== prev.strandedEditorDrafts ||
        state.activeWorktreeId !== prev.activeWorktreeId ||
        state.activeWorkspaceExecutionHostId !== prev.activeWorkspaceExecutionHostId ||
        state.sshConnectionStates !== prev.sshConnectionStates ||
        state.sshStateByEnvironment !== prev.sshStateByEnvironment ||
        ((selectWorktreesByRepo(state) !== selectWorktreesByRepo(prev) ||
          selectDetectedWorktreesByRepo(state) !== selectDetectedWorktreesByRepo(prev) ||
          state.repos !== prev.repos ||
          selectFolderWorkspaces(state) !== selectFolderWorkspaces(prev) ||
          state.floatingWorkspacePath !== prev.floatingWorkspacePath ||
          state.repoCatalogByHost !== prev.repoCatalogByHost ||
          state.worktreeCatalogAuthorityByRepoHost !== prev.worktreeCatalogAuthorityByRepoHost ||
          state.folderWorkspaceCatalogByHost !== prev.folderWorkspaceCatalogByHost ||
          state.runtimeEnvironments !== prev.runtimeEnvironments ||
          state.runtimeEnvironmentCatalogHydrated !== prev.runtimeEnvironmentCatalogHydrated ||
          state.runtimeStatusByEnvironmentId !== prev.runtimeStatusByEnvironmentId) &&
          draftWorkspaces(state) !== lastWorkspaces)
      ) {
        void moveStrandedDrafts()
      }
    })
  }
}

function draftWorkspaces(state: AppState): string {
  return JSON.stringify(
    Object.entries(state.strandedEditorDrafts).flatMap(([ownerKey, drafts]) =>
      drafts.map((draft) => strandedDraftWorkspace(state, ownerKey, draft))
    )
  )
}

/** The server's layout can bring a file's tab, with its stored text, after that text was set aside. */
function isTextInOwnTab(state: AppState, worktreeId: string, draft: PersistedOpenFile): boolean {
  return state.openFiles.some(
    (file) =>
      file.worktreeId === worktreeId &&
      sameEditorFile(file, draft) &&
      unsavedTextOfTab(state, file) === draft.dirtyDraftContent
  )
}

/** Opens each text no tab of its file holds as a dirty untitled tab; the ones not returned failed or still wait for their workspace. */
export async function reopenDraftsInTheirWorkspaces(
  drafts: readonly { worktreeId: string; draft: PersistedOpenFile }[]
): Promise<PersistedOpenFile[]> {
  const state = useAppStore.getState()
  const drafted = new Map<ClosedUnsavedFile, PersistedOpenFile>()
  const inOwnTab: PersistedOpenFile[] = []
  for (const { worktreeId, draft } of drafts) {
    if (draft.dirtyDraftContent !== undefined && isTextInOwnTab(state, worktreeId, draft)) {
      inOwnTab.push(draft)
      continue
    }
    const workspace = strandedDraftWorkspace(state, worktreeId, draft)
    if (draft.dirtyDraftContent !== undefined && workspace !== 'wait') {
      const file: ClosedUnsavedFile = {
        fileId: `${worktreeId}:${draft.filePath}`,
        filePath: draft.filePath,
        content: draft.dirtyDraftContent,
        ...(workspace === 'active' ? {} : { workspace })
      }
      drafted.set(file, draft)
    }
  }
  const failed = new Set(
    await reopenClosedUnsavedFiles([...drafted.keys()], { asDirtyDrafts: true })
  )
  return [
    ...inOwnTab,
    ...[...drafted].flatMap(([file, draft]) => (failed.has(file) ? [] : [draft]))
  ]
}

async function moveStrandedDrafts(): Promise<void> {
  const state = useAppStore.getState()
  if (moving) {
    rerunRequested = true
    return
  }
  if (!state.activeWorktreeId || Object.keys(state.strandedEditorDrafts).length === 0) {
    return
  }
  moving = true
  rerunRequested = false
  lastWorkspaces = draftWorkspaces(state)
  try {
    const recovered = await reopenDraftsInTheirWorkspaces(
      Object.entries(state.strandedEditorDrafts).flatMap(([worktreeId, drafts]) =>
        drafts.map((draft) => ({ worktreeId, draft }))
      )
    )
    // Why only after the tab holds it: the live draft now persists, so the stranded copy may go.
    useAppStore.getState().settleRecoveredStrandedEditorDrafts(new Set(recovered))
    // Why here too: the server's own sync may start later and would not know what it no longer holds.
    for (const [environmentId, patch] of recoveredDraftPatches(useAppStore.getState(), recovered)) {
      await window.api.session.savePureClientDesktopOverlay?.(environmentId, patch).catch(() => {})
    }
  } finally {
    moving = false
  }
  if (rerunRequested) {
    // A switch or connection change during the move was dropped by the in-flight guard.
    void moveStrandedDrafts()
  }
}

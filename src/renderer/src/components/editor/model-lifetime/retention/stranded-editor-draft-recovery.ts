import { useAppStore } from '@/store/index'
import { buildValidWorktreeIdsForSessionHydration } from '#shared/worktree/catalog/degraded-repo-worktree-validity'
import type { AppState } from '@/store/types'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import type { ClosedUnsavedFile } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { subscribeSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  reopenClosedUnsavedFiles,
  withdrawClosedUnsavedFiles
} from '@/lib/editor/unsaved-files/closed-unsaved-files-toast'
import { isReopened, reportReopenedTexts } from '@/lib/editor/unsaved-files/reopened-text-report'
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

type DraftsToReopen = Map<ClosedUnsavedFile, PersistedOpenFile>

/** The same destinations must drive the retry check and the actual file opens. */
function draftWorkspaces(state: AppState, toReopen?: DraftsToReopen): string {
  const workspaces: ReturnType<typeof strandedDraftWorkspace>[] = []
  let valid: Set<string> | undefined
  const validWorktrees = () => {
    valid ??= buildValidWorktreeIdsForSessionHydration(
      state,
      Object.keys(state.strandedEditorDrafts)
    )
    return valid
  }
  for (const [worktreeId, drafts] of Object.entries(state.strandedEditorDrafts)) {
    for (const draft of drafts) {
      const workspace = strandedDraftWorkspace(state, worktreeId, draft, validWorktrees)
      workspaces.push(workspace)
      if (
        !toReopen ||
        draft.dirtyDraftContent === undefined ||
        workspace === 'wait' ||
        isReopened(draft)
      ) {
        continue
      }
      const file: ClosedUnsavedFile = {
        fileId: `${worktreeId}:${draft.filePath}`,
        filePath: draft.filePath,
        content: draft.dirtyDraftContent,
        ...(workspace === 'active' ? {} : { workspace })
      }
      toReopen.set(file, draft)
    }
  }
  return JSON.stringify(workspaces)
}

/** Only texts that made it into a tab can be removed from recovery; each with its new open file. */
async function reopenDraftsInTheirWorkspaces(
  drafted: DraftsToReopen
): Promise<Map<PersistedOpenFile, string>> {
  const openedIn = new Map<PersistedOpenFile, string>()
  await reopenClosedUnsavedFiles([...drafted.keys()], {
    asDirtyDrafts: true,
    onOpened: (file, openFileId) => {
      const draft = drafted.get(file)
      if (draft) {
        openedIn.set(draft, openFileId)
      }
    }
  })
  return openedIn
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
  try {
    const drafted: DraftsToReopen = new Map()
    lastWorkspaces = draftWorkspaces(state, drafted)
    const openedIn = await reopenDraftsInTheirWorkspaces(drafted)
    const recovered = [...openedIn.keys()]
    // Why only after the tab holds it: the live draft now persists, so the stranded copy may go.
    useAppStore
      .getState()
      .settleRecoveredStrandedEditorDrafts(
        new Set(recovered.filter((draft) => draft.runtimeEnvironmentId))
      )
    withdrawClosedUnsavedFiles(undefined, recovered)
    // Why here too: the server's own sync may start later and would not know what it no longer holds.
    await reportReopenedTexts(recovered, openedIn)
  } finally {
    moving = false
  }
  if (rerunRequested) {
    // A switch or connection change during the move was dropped by the in-flight guard.
    void moveStrandedDrafts()
  }
}

import { useAppStore } from '@/store/index'
import { buildValidWorktreeIdsForSessionHydration } from '#shared/worktree/catalog/degraded-repo-worktree-validity'
import type { AppState } from '@/store/types'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import type { ClosedUnsavedFile } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { sameEditorFile } from '../../../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { unsavedTextOfTab } from '@/runtime/workspace-layout/server/held-draft-entries'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { subscribeSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { subscribeAwaitedServerFrames } from '@/runtime/workspace-layout/server/awaited-server-frames'
import { reopenClosedUnsavedFiles } from './closed-unsaved-files-toast'
import { reportReopenedTexts } from './reopened-text-report'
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
    const moveIfPlacesChanged = (): void => {
      if (draftWorkspaces(useAppStore.getState()) !== lastWorkspaces) {
        void moveStrandedDrafts()
      }
    }
    subscribeSharedBotHosts(moveIfPlacesChanged)
    subscribeAwaitedServerFrames(moveIfPlacesChanged)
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

type RecoverableDrafts = {
  toReopen: Map<ClosedUnsavedFile, PersistedOpenFile>
  /** The tab of their file holds them by now. */
  inOwnTab: PersistedOpenFile[]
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

/** The same destinations must drive the retry check and the actual file opens. */
function draftWorkspaces(state: AppState, found?: RecoverableDrafts): string {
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
      if (!found || draft.dirtyDraftContent === undefined) {
        continue
      }
      if (isTextInOwnTab(state, worktreeId, draft)) {
        found.inOwnTab.push(draft)
        continue
      }
      if (workspace === 'wait') {
        continue
      }
      const file: ClosedUnsavedFile = {
        fileId: `${worktreeId}:${draft.filePath}`,
        filePath: draft.filePath,
        content: draft.dirtyDraftContent,
        ...(workspace === 'active' ? {} : { workspace })
      }
      found.toReopen.set(file, draft)
    }
  }
  return JSON.stringify(workspaces)
}

/** Only texts that made it into a tab can be removed from recovery. */
async function reopenDraftsInTheirWorkspaces({
  toReopen,
  inOwnTab
}: RecoverableDrafts): Promise<PersistedOpenFile[]> {
  const failed = new Set(
    await reopenClosedUnsavedFiles([...toReopen.keys()], { asDirtyDrafts: true })
  )
  return [
    ...inOwnTab,
    ...[...toReopen].flatMap(([file, draft]) => (failed.has(file) ? [] : [draft]))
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
  try {
    const found: RecoverableDrafts = { toReopen: new Map(), inOwnTab: [] }
    lastWorkspaces = draftWorkspaces(state, found)
    const recovered = await reopenDraftsInTheirWorkspaces(found)
    // Why only after the tab holds it: the live draft now persists, so the stranded copy may go.
    useAppStore.getState().settleRecoveredStrandedEditorDrafts(new Set(recovered))
    // Why here too: the server's own sync may start later and would not know what it no longer holds.
    await reportReopenedTexts(recovered)
  } finally {
    moving = false
  }
  if (rerunRequested) {
    // A switch or connection change during the move was dropped by the in-flight guard.
    void moveStrandedDrafts()
  }
}

import { useAppStore } from '@/store/index'
import { buildValidWorktreeIdsForSessionHydration } from '#shared/worktree/catalog/degraded-repo-worktree-validity'
import type { AppState } from '@/store/types'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import type { ClosedUnsavedFile } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { sameEditorFile } from '../../../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { unsavedTextOfTab } from '@/runtime/workspace-layout/server/held-draft-entries'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { subscribeSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { strandTextsOfWorkspacesWithoutTabs } from '@/runtime/workspace-layout/server/workspace-without-tabs-texts'
import { subscribeAwaitedServerFrames } from '@/runtime/workspace-layout/server/awaited-server-frames'
import {
  reopenClosedUnsavedFiles,
  withdrawClosedUnsavedFiles
} from '@/lib/editor/unsaved-files/closed-unsaved-files-toast'
import { isReopened, reportReopenedTexts } from '@/lib/editor/unsaved-files/reopened-text-report'
import {
  getWindowOwnershipSnapshot,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { offerTextsWaitingForServers } from '@/lib/editor/unsaved-files/text-waiting-for-server-notice'
import { copyUnsavedTextsOfKeptWorktrees } from '@/lib/editor/unsaved-files/kept-worktree-text-copies'
import {
  isClosedAgain,
  noteRecoveredFile,
  offerTextsClosedAgain
} from '@/lib/editor/unsaved-files/text-closed-again-notice'
import { showTextsOpenedOutOfView } from '@/lib/editor/unsaved-files/text-opened-out-of-view-notice'
import { recoveredDraftPlace } from '@/lib/editor/unsaved-files/gone-workspace-drafts'
import {
  noteDraftsFromBeforeWindowChange,
  strandedDraftWorkspace
} from '@/lib/editor/unsaved-files/stranded-draft-workspace'

let moving = false
let rerunRequested = false
let subscribed = false
/** Where each draft would open, as of the last move: catalog and status changes that move none retry nothing. */
let lastWorkspaces = ''

/** From startup on, moves drafts no tab holds into dirty untitled tabs of their own workspace, or when that is gone another one of its project, else the active one, the common hot-exit pattern; failures stay stranded and retry when a workspace, a host connection or the drafts change. */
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
  // A server's first frame can come before the saved texts are read.
  strandTextsOfWorkspacesWithoutTabs()
  void moveStrandedDrafts()
  void copyUnsavedTextsOfKeptWorktrees()
  if (!subscribed) {
    subscribed = true
    offerTextsWaitingForServers()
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
    subscribeAwaitedServerFrames(() => {
      strandTextsOfWorkspacesWithoutTabs()
      moveIfPlacesChanged()
    })
    useAppStore.subscribe((state, prev) => {
      if (
        state.activeWorktreeId !== prev.activeWorktreeId ||
        state.workspaceSessionReady !== prev.workspaceSessionReady ||
        state.hydrationSucceeded !== prev.hydrationSucceeded ||
        selectDetectedWorktreesByRepo(state) !== selectDetectedWorktreesByRepo(prev)
      ) {
        void copyUnsavedTextsOfKeptWorktrees()
      }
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
          state.startupLocalProjectsRead !== prev.startupLocalProjectsRead ||
          state.startupWorktreeRefreshCompleted !== prev.startupWorktreeRefreshCompleted ||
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

type StrandedDraft = { worktreeId: string; draft: PersistedOpenFile }

type RecoverableDrafts = {
  toReopen: Map<ClosedUnsavedFile, StrandedDraft>
  /** The open file of each text that the tab of its own file holds by now. */
  inOwnTab: Map<PersistedOpenFile, string>
  /** Of recovered files another client closed: only the user opens them again. */
  closedAgain: PersistedOpenFile[]
}

/** The server's layout can bring a file's tab, with its stored text, after that text was set aside. */
function ownTabOfText(
  state: AppState,
  worktreeId: string,
  draft: PersistedOpenFile
): OpenFile | undefined {
  return state.openFiles.find(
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
      const closedAgain = isClosedAgain(draft)
      const workspace = closedAgain
        ? 'wait'
        : strandedDraftWorkspace(state, worktreeId, draft, validWorktrees)
      workspaces.push(workspace)
      if (!found || draft.dirtyDraftContent === undefined || isReopened(draft)) {
        continue
      }
      // Only a server keeps the text itself: a local tab can close before main lets go of the waiting copy.
      const ownTab = draft.runtimeEnvironmentId && ownTabOfText(state, worktreeId, draft)
      if (ownTab) {
        found.inOwnTab.set(draft, ownTab.id)
        continue
      }
      if (closedAgain) {
        found.closedAgain.push(draft)
      }
      if (workspace === 'wait') {
        continue
      }
      const file: ClosedUnsavedFile = {
        fileId: `${worktreeId}:${draft.filePath}`,
        filePath: draft.filePath,
        content: draft.dirtyDraftContent,
        ...recoveredDraftPlace(state, worktreeId, workspace)
      }
      found.toReopen.set(file, { worktreeId, draft })
    }
  }
  return JSON.stringify(workspaces)
}

/** Only texts that made it into a tab can be removed from recovery; each with its open file. */
async function reopenDraftsInTheirWorkspaces(
  toReopen: RecoverableDrafts['toReopen']
): Promise<Map<PersistedOpenFile, string>> {
  const openedIn = new Map<PersistedOpenFile, string>()
  const reopen = (files: RecoverableDrafts['toReopen']) =>
    reopenClosedUnsavedFiles([...files.keys()], {
      asDirtyDrafts: true,
      onOpened: (file, openFileId) => {
        const stranded = files.get(file)
        if (stranded) {
          openedIn.set(stranded.draft, openFileId)
          noteRecoveredFile(useAppStore.getState().openFiles.find((open) => open.id === openFileId))
        }
      }
    })
  const refused = await reopen(toReopen)
  await reopen(inActiveWorkspace(refused, toReopen))
  return openedIn
}

/** Another workspace of a gone one's project can be out of reach (its host or distro is off): nobody would see the text. */
function inActiveWorkspace(
  refused: readonly ClosedUnsavedFile[],
  toReopen: RecoverableDrafts['toReopen']
): RecoverableDrafts['toReopen'] {
  const state = useAppStore.getState()
  const moved: RecoverableDrafts['toReopen'] = new Map()
  for (const file of refused) {
    const stranded = toReopen.get(file)
    const refusedBy = file.workspace?.worktreeId
    if (
      stranded &&
      refusedBy &&
      ![stranded.worktreeId, state.activeWorktreeId].includes(refusedBy)
    ) {
      const { fileId, filePath, content } = file
      const place = recoveredDraftPlace(state, stranded.worktreeId, 'active')
      moved.set({ fileId, filePath, content, ...place }, stranded)
    }
  }
  return moved
}

/** Why only after a tab holds them: the live drafts now persist, so the stranded copies may go. */
async function letGoOfRecovered(openedIn: ReadonlyMap<PersistedOpenFile, string>): Promise<void> {
  const recovered = [...openedIn.keys()]
  useAppStore
    .getState()
    .settleRecoveredStrandedEditorDrafts(
      new Set(recovered.filter((draft) => draft.runtimeEnvironmentId))
    )
  withdrawClosedUnsavedFiles(undefined, recovered)
  // Why here too: the server's own sync may start later and would not know what it no longer holds.
  await reportReopenedTexts(recovered, openedIn)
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
    const found: RecoverableDrafts = { toReopen: new Map(), inOwnTab: new Map(), closedAgain: [] }
    lastWorkspaces = draftWorkspaces(state, found)
    offerTextsClosedAgain(found.closedAgain)
    // Before anything is awaited: these tabs can close while the other texts open.
    const letGo = letGoOfRecovered(found.inOwnTab)
    const openedIn = await reopenDraftsInTheirWorkspaces(found.toReopen)
    showTextsOpenedOutOfView([...found.toReopen.values()], openedIn)
    await letGoOfRecovered(openedIn)
    await letGo
  } finally {
    moving = false
  }
  if (rerunRequested) {
    // A switch or connection change during the move was dropped by the in-flight guard.
    void moveStrandedDrafts()
  }
}

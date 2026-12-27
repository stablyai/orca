import { selectStartPageShown, shownStartPage } from '@/store/slices/ui/start-page-state'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import type { UISlice } from '@/store/slices/ui/ui-slice-contract'
import { toast } from 'sonner'
import type { AppState } from '@/store/types'
import {
  pendingWorktreeCreationIsVisible,
  type WorktreeCreationRequest,
  type PendingWorktreeCreation
} from '@/lib/workspace/creation/pending-worktree-creation'
import {
  getWorkspaceCreateErrorToastMessage,
  type WorkspaceCreateErrorDisplay
} from '@/lib/workspace/creation/workspace-create-error-format'

export function isInstantFolderWorktreeCreation(
  state: Pick<AppState, 'repos'>,
  request: WorktreeCreationRequest
): boolean {
  const hostId = request.workspaceRunContext?.hostId ?? request.executionHostId
  const repos = getIndexedReposById(state.repos, request.repoId).filter(
    (repo) => !hostId || getRepoExecutionHostId(repo) === hostId
  )
  return (
    request.worktreeCreateProgressMode === 'stepped' &&
    repos.length === 1 &&
    isFolderRepo(repos[0]) &&
    request.agentLaunchRoute !== 'structured-native-chat' &&
    !request.ephemeralVmRecipe &&
    !request.ephemeralVmRuntimeId &&
    !request.ephemeralVmRuntimeEnvironmentId
  )
}

export type WorktreeCreationSurfaceInput = {
  activeView: UISlice['activeView']
  activePendingCreationId: string | null
  hasActivePendingCreation: boolean
}

/** The creation is what the user is on: picked, with no start page over it. */
export function isPendingCreationInFront(
  state: Pick<AppState, 'activeView' | 'startPages' | 'activePendingCreationId'>,
  creationId: string
): boolean {
  return state.activePendingCreationId === creationId && !selectStartPageShown(state)
}

export function isWorktreeCreationSelected(
  state: Pick<UISlice, 'activeView' | 'startPages'> & {
    activePendingCreationId: string | null
    pendingWorktreeCreations: Record<string, PendingWorktreeCreation>
  },
  creationId: string,
  originView: UISlice['activeView']
): boolean {
  return (
    isPendingCreationInFront(state, creationId) &&
    (state.activeView === originView ||
      (state.activeView === 'terminal' &&
        state.pendingWorktreeCreations[creationId]?.loaderVisible === true))
  )
}

export function shouldShowWorktreeCreationSurface({
  activeView,
  activePendingCreationId,
  hasActivePendingCreation
}: WorktreeCreationSurfaceInput): boolean {
  return activeView === 'terminal' && activePendingCreationId !== null && hasActivePendingCreation
}

/** A workspace being made covers the main area. */
export function selectPendingCreationShown(
  state: Pick<AppState, 'activeView' | 'activePendingCreationId' | 'pendingWorktreeCreations'>
): boolean {
  const { activeView, activePendingCreationId } = state
  return shouldShowWorktreeCreationSurface({
    activeView,
    activePendingCreationId,
    hasActivePendingCreation:
      activePendingCreationId !== null &&
      pendingWorktreeCreationIsVisible(state.pendingWorktreeCreations[activePendingCreationId])
  })
}

/** What the start page selectors below read. */
export type CreationSurfaceState = Pick<
  AppState,
  | 'activeView'
  | 'activePendingCreationId'
  | 'pendingWorktreeCreations'
  | 'startPages'
  | 'activeWorktreeId'
  | 'activeGroupIdByWorktree'
  | 'groupsByWorktree'
>

/** The tab group the start page opened over, which a full page hides along with the rest. */
export function selectGroupIdBehindStartPage(state: CreationSurfaceState): string | null {
  const { startPages, activeWorktreeId } = state
  if (
    startPages.length === 0 ||
    !activeWorktreeId ||
    !selectStartPageShown(state) ||
    selectPendingCreationShown(state)
  ) {
    return null
  }
  const groups = state.groupsByWorktree[activeWorktreeId] ?? []
  const own = shownStartPage(startPages)?.groupId
  const focused = state.activeGroupIdByWorktree[activeWorktreeId]
  return (
    (groups.find(({ id }) => id === own) ?? groups.find(({ id }) => id === focused))?.id ?? null
  )
}

/** The tab group the start page is a tab of, or null when it has the main area to itself. */
export function selectStartPageGroupId(state: CreationSurfaceState): string | null {
  return shownStartPage(state.startPages)?.fullPage ? null : selectGroupIdBehindStartPage(state)
}

/** Whether a tab group is out of sight under the start page. */
export function isGroupUnderStartPage(
  state: CreationSurfaceState,
  worktreeId: string,
  groupId: string
): boolean {
  const behind = selectGroupIdBehindStartPage(state)
  return shownStartPage(state.startPages)?.fullPage
    ? behind !== null && worktreeId === state.activeWorktreeId
    : groupId === behind
}

/** The start page is the selected tab, so tab commands are its own. */
export function selectStartPageFocused(state: CreationSurfaceState): boolean {
  const groupId = selectStartPageGroupId(state)
  return groupId === null || !state.activeWorktreeId
    ? selectStartPageShown(state)
    : groupId === state.activeGroupIdByWorktree[state.activeWorktreeId]
}

/** Anything about to start covers the main area: a workspace being made, or the start page. */
export function selectWorktreeCreationSurfaceShown(state: CreationSurfaceState): boolean {
  return (
    selectPendingCreationShown(state) ||
    (selectStartPageShown(state) && selectStartPageGroupId(state) === null)
  )
}

/** The workspace fills the main pane: selected on the terminal view, with nothing about to start over it. */
export function selectWorkspaceShown(
  state: Pick<
    AppState,
    | 'activeView'
    | 'activeWorktreeId'
    | 'activePendingCreationId'
    | 'pendingWorktreeCreations'
    | 'startPages'
  >,
  workspaceId: string
): boolean {
  return (
    state.activeView === 'terminal' &&
    state.activeWorktreeId === workspaceId &&
    !selectStartPageShown(state) &&
    !selectPendingCreationShown(state)
  )
}

/** The workspace whose panels and Bot chrome the right sidebar shows: none during creation, which keeps the prior workspace active until handoff. */
export function selectRightSidebarOwnerWorktreeId(state: AppState): string | null {
  return selectPendingCreationShown(state) ? null : state.activeWorktreeId
}

// Why: the created row is listed before completion, so a user may already have opened it.
export function isCreatedWorkspaceInView(
  state: Parameters<typeof isWorktreeCreationSelected>[0] & { activeWorktreeId: string | null },
  creationId: string,
  worktreeId: string,
  originView: UISlice['activeView']
): boolean {
  return (
    isWorktreeCreationSelected(state, creationId, originView) ||
    (state.activeView === 'terminal' &&
      state.activePendingCreationId === null &&
      !selectStartPageShown(state) &&
      state.activeWorktreeId === worktreeId)
  )
}

export function showWorktreeCreationError(
  state: Pick<
    AppState,
    | 'activeView'
    | 'activePendingCreationId'
    | 'pendingWorktreeCreations'
    | 'startPages'
    | 'setActiveView'
    | 'setActivePendingWorktreeCreation'
    | 'updatePendingWorktreeCreation'
  >,
  creationId: string,
  originView: UISlice['activeView'],
  error: WorkspaceCreateErrorDisplay,
  request?: WorktreeCreationRequest
): void {
  const message = getWorkspaceCreateErrorToastMessage(error)
  const selected = isWorktreeCreationSelected(state, creationId, originView)
  if (!selected && state.activePendingCreationId === creationId) {
    state.setActivePendingWorktreeCreation(null)
  }
  state.updatePendingWorktreeCreation(creationId, {
    status: 'error',
    error: message,
    errorHelp: error.help,
    ...(request ? { request } : {})
  })
  if (selected) {
    state.setActiveView('terminal')
  } else {
    toast.error(message)
  }
}

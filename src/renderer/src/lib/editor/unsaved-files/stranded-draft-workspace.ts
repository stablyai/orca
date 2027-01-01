import type { AppState } from '@/store/types'
import type { ClosedUnsavedFile } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { ownedEditorSshExecutionHostId } from '#shared/workspace-session/workspace-session-pane-ownership'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { buildValidWorktreeIdsForSessionHydration } from '#shared/worktree/catalog/degraded-repo-worktree-validity'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId, splitWorktreeId } from '#shared/worktree/id'
import {
  awaitsListing,
  isOfferedInNotice
} from '@/store/slices/worktrees/teardown/missing-workspace-unsaved-texts'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { collectMovedInRuntimeWorkspaces } from '@/runtime/window-ownership/window-ownership-move-in-detection'
import { awaitsServerFrames } from '@/runtime/workspace-layout/server/awaited-server-frames'
import { isLiveEnvironment } from '@/runtime/web-session-tabs-sync/identity/mirror-row-ownership'
import { isHostCatalogIdentityCurrent } from '@/store/host-catalog/host-catalog-fence'
import { selectDetectedWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { isKeptWorktree } from '@/store/slices/worktrees/listing/kept-worktree-ids-by-host'
import { workspaceCatalogConfirmsAbsence } from '@/store/workspaces/catalog/workspace-catalog-absence'
import {
  currentWindowKey,
  isCurrentTabWindowWorkspace,
  isWorkspaceOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import type { WindowOwnershipSnapshot } from '#shared/window-ownership/window-claims'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { isOnlyInThisWindow } from '@/store/slices/editor/hydration/moved-project-edits'
import { recoveredDraftPlace, siblingOfGoneWorkspace } from './gone-workspace-drafts'
import {
  isDisconnectedRuntimeHostState,
  runtimeHostConnectionStateForEntry
} from '@/runtime/hosts/connections/runtime-host-connection-state'
import type { RuntimeHostConnectionState } from '#shared/remote-runtime/host-status/runtime-host-connection-state'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { selectWslHostAwaitingUserConnect } from '@/runtime/hosts/wsl/wsl-host-awaiting-user-connect'

/** Where a stranded draft opens; 'wait' while its own workspace exists but cannot take it yet. */
type StrandedDraftWorkspace = NonNullable<ClosedUnsavedFile['workspace']> | 'active' | 'wait'

/** Drafts from before their workspace came to this window: the window reads them again, and the other one may have recovered them. */
const fromBeforeWindowChange = new WeakSet<object>()

export function noteDraftsFromBeforeWindowChange(
  drafts: AppState['strandedEditorDrafts'],
  previous: WindowOwnershipSnapshot,
  next: WindowOwnershipSnapshot
): void {
  for (const entries of collectMovedInRuntimeWorkspaces(
    previous,
    next,
    currentWindowKey()
  ).values()) {
    for (const { workspaceKey } of entries) {
      drafts[workspaceKey]?.forEach((draft) => fromBeforeWindowChange.add(draft))
    }
  }
}

function draftExecutionHostId(
  worktreeId: string,
  draft: Pick<PersistedOpenFile, 'runtimeEnvironmentId' | 'executionHostId'>
): {
  environmentId: string | undefined
  sshHostId: `ssh:${string}` | undefined
  draftHostId: ExecutionHostId | undefined
} {
  if (isFloatingWorkspaceId(worktreeId)) {
    return { environmentId: undefined, sshHostId: undefined, draftHostId: undefined }
  }
  const environmentId = draft.runtimeEnvironmentId?.trim() || undefined
  const sshHostId = environmentId ? undefined : ownedEditorSshExecutionHostId(draft.executionHostId)
  return {
    environmentId,
    sshHostId,
    draftHostId: environmentId ? toRuntimeExecutionHostId(environmentId) : sshHostId
  }
}

export function strandedDraftWorkspace(
  state: AppState,
  worktreeId: string,
  draft: Pick<PersistedOpenFile, 'runtimeEnvironmentId' | 'executionHostId'>,
  validWorktrees = () => buildValidWorktreeIdsForSessionHydration(state, [worktreeId])
): StrandedDraftWorkspace {
  if (fromBeforeWindowChange.has(draft) || awaitsListing(worktreeId, draft)) {
    return 'wait'
  }
  const isFloating = isFloatingWorkspaceId(worktreeId)
  const { environmentId, sshHostId, draftHostId } = draftExecutionHostId(worktreeId, draft)
  if (!state.getKnownWorktreeById(worktreeId, draftHostId)) {
    if (isOfferedInNotice(draft) || isArchivedWorkspace(state, worktreeId)) {
      return 'wait'
    }
    // A catalog still loading, or a paired server's or SSH host's while away, proves no workspace gone.
    const mayExist =
      environmentId && draftHostId
        ? !isRemovedServer(state, environmentId) &&
          (!isRuntimeConnected(state, environmentId) ||
            !serverListsConfirmAbsence(state, worktreeId, draftHostId))
        : isFloating ||
          (sshHostId !== undefined && !isReachable(state, sshHostId)) ||
          !startupListsConfirm(state, worktreeId) ||
          (!isKeptWorktree(state, worktreeId) && validWorktrees().has(worktreeId))
    if (mayExist) {
      return 'wait'
    }
    const sibling = siblingOfGoneWorkspace(state, worktreeId, draftHostId)
    // Its text would stay unseen until that server is back.
    const place = sibling && isReachable(state, sibling.executionHostId) ? sibling : 'active'
    return placeAwaitsLayout(state, place) ? 'wait' : place
  }
  const executionHostId = draftHostId ?? getResolvedExecutionHostIdForWorktree(state, worktreeId)
  const host = parseExecutionHostId(executionHostId)
  // Creating its file on an offline paired server or SSH host could start that host or fail.
  if (
    !host ||
    (host.kind === 'runtime' && !isRuntimeConnected(state, host.environmentId)) ||
    (host.kind === 'ssh' && !isReachable(state, host.id))
  ) {
    return 'wait'
  }
  // Two hosts list this workspace and the other one's is selected: the tab would go there.
  const tabsGoTo = runtimeEnvironmentIdUnlessTwin(state, worktreeId)
  if (tabsGoTo !== (host.kind === 'runtime' ? host.environmentId : null)) {
    return 'wait'
  }
  // The server's layout can still bring the file's own tab, with this text.
  if (host.kind === 'runtime' && awaitsServerFrames(state, host.environmentId, worktreeId)) {
    return 'wait'
  }
  // Its window recovers it; main refuses a tab from this one.
  // A popped-out group's window owns no workspace, yet only it has the text of its closed tab.
  return isWorkspaceOwnedByThisWindow(worktreeId, host.id) ||
    (isOnlyInThisWindow(draft) && isCurrentTabWindowWorkspace(worktreeId, host.id))
    ? { worktreeId, executionHostId: host.id }
    : 'wait'
}

/** The server whose return opens the draft in its own, listed workspace; null when the draft waits for none. */
export function serverDraftWaitsFor(
  state: AppState,
  worktreeId: string,
  draft: Pick<PersistedOpenFile, 'runtimeEnvironmentId' | 'executionHostId'>
): string | null {
  const { draftHostId } = draftExecutionHostId(worktreeId, draft)
  if (
    isFloatingWorkspaceId(worktreeId) ||
    fromBeforeWindowChange.has(draft) ||
    awaitsListing(worktreeId, draft) ||
    !state.getKnownWorktreeById(worktreeId, draftHostId)
  ) {
    return null
  }
  const host = parseExecutionHostId(
    draftHostId ?? getResolvedExecutionHostIdForWorktree(state, worktreeId)
  )
  return host?.kind === 'runtime' &&
    !isRemovedServer(state, host.environmentId) &&
    !isRuntimeConnected(state, host.environmentId) &&
    isWorkspaceOwnedByThisWindow(worktreeId, host.id)
    ? host.environmentId
    : null
}

/** Known to be off; false while its connection or its distro is still being checked. */
export function isServerOff(state: AppState, environmentId: string): boolean {
  const environment = runtimeEnvironmentById(state.runtimeEnvironments, environmentId)
  if (environment && isWslHostRuntimeEnvironment(environment)) {
    const hostState = state.wslHostStatuses[environmentId]?.state
    // With WSL hosts off, nothing connects a host the user has not.
    return (
      hostState === 'distro-stopped' ||
      hostState === 'failed' ||
      selectWslHostAwaitingUserConnect(state, environmentId)
    )
  }
  return isDisconnectedRuntimeHostState(serverConnectionState(state, environmentId))
}

/** Where a notice's Reopen tries a gone workspace's text, in turn; never a server it would have to start. */
export function reopenPlaces(
  state: AppState,
  draft: PersistedOpenFile
): ReturnType<typeof recoveredDraftPlace>[] {
  const { worktreeId } = draft
  const { draftHostId: hostId } = draftExecutionHostId(worktreeId, draft)
  const sibling = siblingOfGoneWorkspace(state, worktreeId, hostId)
  const activeHostId =
    state.activeWorkspaceExecutionHostId ??
    (state.activeWorktreeId
      ? getResolvedExecutionHostIdForWorktree(state, state.activeWorktreeId)
      : undefined)
  return [
    ...(sibling && isReachable(state, sibling.executionHostId) ? [sibling] : []),
    ...(state.activeWorktreeId &&
    (state.activeWorktreeId !== sibling?.worktreeId ||
      (activeHostId ?? sibling.executionHostId) !== sibling.executionHostId) &&
    isReachable(state, activeHostId)
      ? (['active'] as const)
      : [])
  ].map((place) => recoveredDraftPlace(state, worktreeId, place))
}

/** Until startup has read the lists again, projects can be missing and rows can be last session's. */
function startupListsConfirm(state: AppState, worktreeId: string): boolean {
  if (state.startupWorktreeRefreshCompleted) {
    return true
  }
  // A host that hangs holds that up; a gone project or a finished scan needs no other scan.
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  return (
    state.startupLocalProjectsRead &&
    parseWorkspaceKey(worktreeId)?.type !== 'folder' &&
    (state.repos.some(({ id }) => id === repoId)
      ? selectDetectedWorktreesByRepo(state)[repoId]?.authoritative === true
      : pairedServersListedProjects(state))
  )
}

/** A text kept without its server can be of a project that only a server lists. */
function pairedServersListedProjects(state: AppState): boolean {
  return (
    state.runtimeEnvironmentCatalogHydrated &&
    state.runtimeEnvironments.every(({ id }) => {
      const projects = state.repoCatalogByHost[toRuntimeExecutionHostId(id)]
      return projects !== undefined && isHostCatalogIdentityCurrent(state, projects)
    })
  )
}

/** Its server's first layout would drop a tab made before it. */
function placeAwaitsLayout(
  state: AppState,
  place: NonNullable<ClosedUnsavedFile['workspace']> | 'active'
): boolean {
  const worktreeId = place === 'active' ? state.activeWorktreeId : place.worktreeId
  const host = place === 'active' ? null : parseExecutionHostId(place.executionHostId)
  const environmentId =
    place === 'active'
      ? runtimeEnvironmentIdUnlessTwin(state, worktreeId)
      : host?.kind === 'runtime' && host.environmentId
  return Boolean(
    worktreeId && environmentId && awaitsServerFrames(state, environmentId, worktreeId)
  )
}

function isArchivedWorkspace(state: AppState, worktreeId: string): boolean {
  const listing = selectDetectedWorktreesByRepo(state)[getRepoIdFromWorktreeId(worktreeId)]
  return listing?.archivedInOrca?.includes(worktreeId) === true
}

function isRemovedServer(state: AppState, environmentId: string): boolean {
  return state.runtimeEnvironmentCatalogHydrated && !isLiveEnvironment(state, environmentId)
}

function serverListsConfirmAbsence(
  state: AppState,
  worktreeId: string,
  hostId: ExecutionHostId
): boolean {
  const projects = state.repoCatalogByHost[hostId]
  if (!projects || !isHostCatalogIdentityCurrent(state, projects)) {
    return false
  }
  const repoId = splitWorktreeId(worktreeId)?.repoId
  return (
    (repoId !== undefined && !findIndexedRepoOwnerForHost(state.repos, repoId, hostId)) ||
    workspaceCatalogConfirmsAbsence(state, worktreeId, hostId)
  )
}

function isReachable(state: AppState, hostId: ExecutionHostId | null | undefined): boolean {
  const host = parseExecutionHostId(hostId)
  if (host?.kind === 'ssh') {
    return state.sshConnectionStates.get(host.targetId)?.status === 'connected'
  }
  return host?.kind !== 'runtime' || isRuntimeConnected(state, host.environmentId)
}

function serverConnectionState(state: AppState, environmentId: string): RuntimeHostConnectionState {
  return runtimeHostConnectionStateForEntry(
    runtimeHostStatusEntry(state.runtimeStatusByEnvironmentId, environmentId)
  )
}

function isRuntimeConnected(state: AppState, environmentId: string): boolean {
  return serverConnectionState(state, environmentId) === 'connected'
}

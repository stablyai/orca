import { useAppStoreFields, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { resolveWorktreeOperationRouteResult } from '@/lib/workspace/ownership/worktree-operation-route'
import type {
  WorktreeOperationRoute,
  WorktreeOperationRouteResolution
} from '@/lib/workspace/ownership/worktree-operation-route'
import { onPairedWebClientHost } from '@/app-shell/platform/paired-web-client-host'
import { listedRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { resolveWorkspaceDirectory } from '@/lib/workspace/paths/workspace-directory'
import { createNativeChatTabOwnerSelector } from '@/lib/agent-session/tab-identity/native-chat-tab-owner'
import { captureDirectSshMutationExpectation } from '@/runtime/hosts/ssh/ssh-mutation-expectation'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { resolveNativeChatTabDirectory } from '../../pane/routing/native-chat-tab-directory'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { useMemo } from 'react'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { isHostCatalogIdentityCurrent } from '@/store/host-catalog/host-catalog-fence'
import { hasCurrentWorktreeCatalog } from '@/store/slices/worktrees/listing/worktree-catalog-absence'
import { folderWorkspaceCatalogConfirmsAbsence } from '@/store/workspaces/catalog/workspace-catalog-absence'
import { shallow } from '@/store/shallow'
import { firstRegisteredStructuredChatTab } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

/** The transcript must not read until ownership and its path are both known. */
export type NativeChatImageRuntimeContext = RuntimeFileOperationArgs | null
/** Null while the place is not known yet; `unreachable` once nothing still loading can name it. */
type NativeChatImageRoute = NativeChatImageRuntimeContext | 'unreachable'

const WORKTREE_IMAGE_ROUTE_FIELDS = [
  ...workspaceOwnerKeys,
  'floatingWorkspacePath',
  'sshConnectionStates',
  'sshStateByEnvironment'
] as const

export type WorktreeImageRouteState = Pick<AppState, (typeof WORKTREE_IMAGE_ROUTE_FIELDS)[number]>

const ROUTE_FIELDS = [
  ...workspaceOwnerKeys,
  'workspaceSessionReady',
  'repoCatalogByHost',
  'folderWorkspaceCatalogByHost',
  'worktreeCatalogAuthorityByRepoHost',
  // Moves when a host's connection drops, which makes the lists it sent old.
  'environmentSshStateEpoch',
  'floatingWorkspacePath',
  'structuredSessionLaunchDirectoryByTabId',
  'sshConnectionStates',
  'sshStateByEnvironment'
] as const

type RouteState = Pick<AppState, (typeof ROUTE_FIELDS)[number]>
type OwnerState = RouteState & Pick<AppState, 'tabsByWorktree' | 'unifiedTabsByWorktree'>

function selectWorktreeImageRouteInputs(state: WorktreeImageRouteState) {
  return {
    settings: state.settings,
    repos: state.repos,
    worktreesByRepo: selectWorktreesByRepo(state),
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
    folderWorkspaces: selectFolderWorkspaces(state),
    floatingWorkspacePath: state.floatingWorkspacePath,
    projectGroups: state.projectGroups,
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds,
    wslMovedProjects: state.wslMovedProjects,
    activeWorktreeId: state.activeWorktreeId,
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey
  }
}

// Catalog routing is independent of the addressed launch pin and SSH generation.
function selectNativeChatImageRouteState(state: OwnerState) {
  return {
    workspaceSessionReady: state.workspaceSessionReady,
    repoCatalogByHost: state.repoCatalogByHost,
    folderWorkspaceCatalogByHost: state.folderWorkspaceCatalogByHost,
    worktreeCatalogAuthorityByRepoHost: state.worktreeCatalogAuthorityByRepoHost,
    environmentSshStateEpoch: state.environmentSshStateEpoch,
    ...selectWorktreeImageRouteInputs(state)
  }
}

// Why: floating has no catalog row for the route resolver to find, and it always runs locally.
const FLOATING_ROUTE: WorktreeOperationRoute = {
  executionHostId: 'local',
  runtimeEnvironmentId: null
}
const FLOATING_WORKSPACE_ROUTE: WorktreeOperationRouteResolution = {
  kind: 'resolved',
  route: FLOATING_ROUTE
}

// Keep target identity stable so unrelated store changes cannot look like an image-owner change.
const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const environmentTargets = new Map<string, RuntimeClientTarget>()

function stableTargetForRoute(runtimeEnvironmentId: string | null): RuntimeClientTarget {
  if (!runtimeEnvironmentId) {
    return LOCAL_TARGET
  }
  let target = environmentTargets.get(runtimeEnvironmentId)
  if (!target) {
    target = runtimeTargetForOwnerEnvironment(runtimeEnvironmentId)
    environmentTargets.set(runtimeEnvironmentId, target)
  }
  return target
}

function buildImageRuntimeContextFromRoute(
  state: Omit<WorktreeImageRouteState, 'sshConnectionStates' | 'sshStateByEnvironment'>,
  worktreeId: string,
  route: WorktreeOperationRoute,
  worktreePath: string | null
): NativeChatImageRuntimeContext {
  const executionHostId =
    route.executionHostId ??
    (route.runtimeEnvironmentId ? toRuntimeExecutionHostId(route.runtimeEnvironmentId) : null)
  if (!executionHostId) {
    return null
  }
  const match = isFloatingWorkspaceId(worktreeId)
    ? null
    : resolveOwner(
        { ...state, activeWorktreeId: null, activeWorkspaceExecutionHostId: null },
        { workspaceId: worktreeId, hostId: executionHostId }
      )
  const authority = match?.kind === 'resolved' ? match.owner : undefined
  if (
    authority &&
    (authority.endpoint.kind === 'environment' ? authority.endpoint.environmentId : null) !==
      route.runtimeEnvironmentId
  ) {
    return null
  }
  const host = parseExecutionHostId(authority?.at ?? executionHostId)
  // Why: an `ssh:` host is served only through its paired server; without one there is no route.
  if (!host || (host.kind === 'ssh' && !route.runtimeEnvironmentId)) {
    return null
  }
  const context: RuntimeFileOperationArgs = {
    target: stableTargetForRoute(route.runtimeEnvironmentId),
    worktreeId,
    worktreePath,
    expectedExecutionHostId: host.kind === 'ssh' ? host.id : 'local'
  }
  if (route.runtimeEnvironmentId) {
    const environment = state.runtimeEnvironments.find(
      (entry) => entry.id === route.runtimeEnvironmentId
    )
    context.expectedEnvironmentPairingRevision = listedRuntimeEnvironmentRevision(
      environment,
      route.runtimeEnvironmentId
    )
  }
  return context
}

function resolveNativeChatImageRouteContext(
  state: Omit<RouteState, 'sshConnectionStates' | 'sshStateByEnvironment'> &
    Pick<OwnerState, 'unifiedTabsByWorktree'>,
  tabId: string,
  owner: string | null
): NativeChatImageRuntimeContext {
  if (!owner || !resolveNativeChatTabDirectory(state, tabId, owner)) {
    return null
  }
  const routeResolution = isFloatingWorkspaceId(owner)
    ? FLOATING_WORKSPACE_ROUTE
    : resolveWorktreeOperationRouteResult(state, owner)
  if (routeResolution.kind !== 'resolved') {
    return null
  }
  const route = routeResolution.route
  const executionHostId =
    route.executionHostId ??
    (route.runtimeEnvironmentId ? toRuntimeExecutionHostId(route.runtimeEnvironmentId) : null)
  if (!executionHostId) {
    return null
  }
  const worktreePath = resolveNativeChatTabDirectory(state, tabId, owner, executionHostId)
  if (!worktreePath) {
    return null
  }
  return buildImageRuntimeContextFromRoute(state, owner, route, worktreePath)
}

function resolveWorktreeBaseImageRuntimeContext(
  state: Omit<WorktreeImageRouteState, 'sshConnectionStates' | 'sshStateByEnvironment'>,
  worktreeId: string | null | undefined
): NativeChatImageRuntimeContext {
  if (!worktreeId) {
    return null
  }
  const routeResolution: WorktreeOperationRouteResolution = isFloatingWorkspaceId(worktreeId)
    ? { kind: 'resolved', route: onPairedWebClientHost(state, FLOATING_ROUTE) }
    : resolveWorktreeOperationRouteResult(state, worktreeId)
  if (routeResolution.kind !== 'resolved') {
    return null
  }
  const route = routeResolution.route
  const executionHostId =
    route.executionHostId ??
    (route.runtimeEnvironmentId ? toRuntimeExecutionHostId(route.runtimeEnvironmentId) : null)
  if (!executionHostId) {
    return null
  }
  const worktreePath = resolveWorkspaceDirectory(state, worktreeId, executionHostId)
  return buildImageRuntimeContextFromRoute(state, worktreeId, route, worktreePath)
}

/** Whether an unresolved place is settled: its own computer has listed the project, or is gone. */
function isNativeChatImageRouteUnreachable(state: OwnerState, owner: string | null): boolean {
  if (
    !owner ||
    // Always here; only its folder can still be loading.
    isFloatingWorkspaceId(owner) ||
    !state.workspaceSessionReady ||
    !state.runtimeEnvironmentCatalogHydrated
  ) {
    return false
  }
  // The computer the chat was kept for wins: a route can follow another computer's copy of the project.
  const restored = parseExecutionHostId(state.restoredRuntimeHostIdByWorkspaceSessionKey[owner])
  const resolution = resolveWorktreeOperationRouteResult(state, owner)
  const route =
    restored?.kind !== 'runtime' && resolution.kind === 'resolved' ? resolution.route : null
  const environmentId =
    restored?.kind === 'runtime' ? restored.environmentId : route?.runtimeEnvironmentId
  if (environmentId && !state.runtimeEnvironments.some(({ id }) => id === environmentId)) {
    return true
  }
  const computerId: ExecutionHostId = environmentId
    ? toRuntimeExecutionHostId(environmentId)
    : LOCAL_EXECUTION_HOST_ID
  const hostId = route?.executionHostId ?? computerId
  const scope = parseWorkspaceKey(owner)
  if (scope?.type === 'folder') {
    return folderWorkspaceCatalogConfirmsAbsence(state, scope.folderWorkspaceId, hostId)
  }
  // Another computer's listing of the same project says nothing about this one's.
  const repoId = getRepoIdFromWorktreeId(owner)
  if (hasCurrentWorktreeCatalog(state, repoId, hostId)) {
    return true
  }
  const projects = state.repoCatalogByHost[computerId]
  if (!projects || !isHostCatalogIdentityCurrent(state, projects)) {
    return false
  }
  // An `ssh:` host without a paired server has no route, listed or not.
  return (
    (!environmentId && parseExecutionHostId(hostId)?.kind === 'ssh') ||
    ![hostId, computerId].some((id) => findIndexedRepoOwnerForHost(state.repos, repoId, id))
  )
}

function withSshExpectation(
  state: Pick<OwnerState, 'sshConnectionStates' | 'sshStateByEnvironment'>,
  context: NativeChatImageRuntimeContext
): NativeChatImageRuntimeContext {
  const host = parseExecutionHostId(context?.expectedExecutionHostId)
  if (context && host?.kind === 'ssh') {
    try {
      const expectation = captureDirectSshMutationExpectation(
        state,
        host.targetId,
        context.target.kind === 'environment' ? context.target.environmentId : null
      )
      return { ...context, ...expectation }
    } catch {
      return null
    }
  }
  return context
}

/** Floating pins are addressed by both tab and session identity. */
function createNativeChatImageOwnerSelector(tabId: string) {
  const selectOwner = createNativeChatTabOwnerSelector(tabId)
  return (state: OwnerState) => {
    const owner = selectOwner(state)
    const floatingTab =
      owner && isFloatingWorkspaceId(owner)
        ? firstRegisteredStructuredChatTab(state.unifiedTabsByWorktree[owner], tabId)
        : undefined
    return {
      ...selectNativeChatImageRouteState(state),
      owner,
      floatingTab,
      pin: floatingTab ? state.structuredSessionLaunchDirectoryByTabId[tabId] : undefined
    }
  }
}

/** Keep equal resolved contexts stable without re-deriving routes for unrelated owner inputs. */
function createNativeChatImageRouteSelector(tabId: string) {
  const selectOwner = createNativeChatImageOwnerSelector(tabId)
  let previousInputs: ReturnType<typeof selectOwner> | undefined
  let baseRoute: NativeChatImageRoute = null
  let context: NativeChatImageRoute = null
  return (state: OwnerState): NativeChatImageRoute => {
    const ownerState = selectOwner(state)
    if (!previousInputs || !shallow(previousInputs, ownerState)) {
      previousInputs = ownerState
      const unifiedTabsByWorktree =
        ownerState.owner && ownerState.floatingTab
          ? { [ownerState.owner]: [ownerState.floatingTab] }
          : {}
      baseRoute =
        resolveNativeChatImageRouteContext(
          {
            ...ownerState,
            unifiedTabsByWorktree,
            structuredSessionLaunchDirectoryByTabId: ownerState.pin
              ? { [tabId]: ownerState.pin }
              : {}
          },
          tabId,
          ownerState.owner
        ) ?? (isNativeChatImageRouteUnreachable(state, ownerState.owner) ? 'unreachable' : null)
    }
    const resolved = baseRoute === 'unreachable' ? baseRoute : withSshExpectation(state, baseRoute)
    context = shallow(context, resolved) ? context : resolved
    return context
  }
}

export function createWorktreeImageRuntimeContextSelector(worktreeId: string) {
  let previousInputs: ReturnType<typeof selectWorktreeImageRouteInputs> | undefined
  let baseContext: NativeChatImageRuntimeContext = null
  let context: NativeChatImageRuntimeContext = null
  return (state: WorktreeImageRouteState): NativeChatImageRuntimeContext => {
    const routeInputs = selectWorktreeImageRouteInputs(state)
    if (!previousInputs || !shallow(previousInputs, routeInputs)) {
      previousInputs = routeInputs
      baseContext = resolveWorktreeBaseImageRuntimeContext(routeInputs, worktreeId)
    }
    const resolved = withSshExpectation(state, baseContext)
    context = shallow(context, resolved) ? context : resolved
    return context
  }
}

export function useWorktreeImageRuntimeContext(
  worktreeId: string,
  enabled = true
): NativeChatImageRuntimeContext {
  const selectContext = useMemo(
    () => createWorktreeImageRuntimeContextSelector(worktreeId),
    [worktreeId]
  )
  return useAppStoreFieldsWhen(enabled, WORKTREE_IMAGE_ROUTE_FIELDS, selectContext, null)
}

export function useNativeChatImageRoute(tabId: string): NativeChatImageRoute {
  const selectRoute = useMemo(() => createNativeChatImageRouteSelector(tabId), [tabId])
  return useAppStoreFields(
    [...ROUTE_FIELDS, 'tabsByWorktree', 'unifiedTabsByWorktree'],
    selectRoute
  )
}

import { useAppStoreFields } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { resolveWorktreeOperationRouteResult } from '@/lib/workspace/ownership/worktree-operation-route'
import type { WorktreeOperationRouteResolution } from '@/lib/workspace/ownership/worktree-operation-route'
import {
  createNativeChatTabOwnerSelector,
  findNativeChatTabOwnerWorktreeId
} from '../../pane/ownership/native-chat-tab-owner'
import { captureDirectSshMutationExpectation } from '@/runtime/hosts/ssh/ssh-mutation-expectation'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import { resolveNativeChatTabDirectory } from '../../pane/routing/native-chat-tab-directory'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { useMemo } from 'react'
import { shallow } from '@/store/shallow'
import { firstRegisteredStructuredChatTab } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { wslMovedChatHostWorkspace } from '@/store/repos/wsl-moved-chat-host-workspace'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** The transcript must not read until ownership and its path are both known. */
export type NativeChatImageRuntimeContext = RuntimeFileOperationArgs | null

const ROUTE_FIELDS = [
  ...workspaceOwnerKeys,
  'floatingWorkspacePath',
  'structuredSessionLaunchDirectoryByTabId',
  'sshConnectionStates',
  'sshStateByEnvironment'
] as const

type RouteState = Pick<AppState, (typeof ROUTE_FIELDS)[number]>
type OwnerState = RouteState & Pick<AppState, 'tabsByWorktree' | 'unifiedTabsByWorktree'>

// Catalog routing is independent of the addressed launch pin and SSH generation.
function selectNativeChatImageRouteState(state: OwnerState) {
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

export function selectNativeChatImageOwnerState(state: AppState): OwnerState {
  return {
    ...selectNativeChatImageRouteState(state),
    sshConnectionStates: state.sshConnectionStates,
    sshStateByEnvironment: state.sshStateByEnvironment,
    structuredSessionLaunchDirectoryByTabId: state.structuredSessionLaunchDirectoryByTabId,
    tabsByWorktree: state.tabsByWorktree,
    unifiedTabsByWorktree: state.unifiedTabsByWorktree
  }
}

// Why: floating has no catalog row for the route resolver to find, and it always runs locally.
const FLOATING_WORKSPACE_ROUTE: WorktreeOperationRouteResolution = {
  kind: 'resolved',
  route: { executionHostId: 'local', runtimeEnvironmentId: null }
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

export function resolveNativeChatImageRuntimeContext(
  state: OwnerState,
  tabId: string
): NativeChatImageRuntimeContext {
  return resolveNativeChatImageRuntimeContextForOwner(
    state,
    tabId,
    findNativeChatTabOwnerWorktreeId(state, tabId)
  )
}

export function resolveNativeChatImageRuntimeContextForOwner(
  state: RouteState & Pick<OwnerState, 'unifiedTabsByWorktree'>,
  tabId: string,
  owner: string | null
): NativeChatImageRuntimeContext {
  return withSshExpectation(state, resolveNativeChatImageRouteContext(state, tabId, owner))
}

function resolveNativeChatImageRouteContext(
  state: Omit<RouteState, 'sshConnectionStates' | 'sshStateByEnvironment'> &
    Pick<OwnerState, 'unifiedTabsByWorktree'>,
  tabId: string,
  owner: string | null
): NativeChatImageRuntimeContext {
  if (!owner) {
    return null
  }
  if (!resolveNativeChatTabDirectory(state, tabId, owner)) {
    return movedImageRouteContext(state, owner)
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
  const match = resolveOwner(
    { ...state, activeWorktreeId: null, activeWorkspaceExecutionHostId: null },
    { workspaceId: owner, hostId: executionHostId }
  )
  const authority = match.kind === 'resolved' ? match.owner : undefined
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
    worktreeId: owner,
    worktreePath,
    expectedExecutionHostId: host.kind === 'ssh' ? host.id : 'local'
  }
  if (route.runtimeEnvironmentId) {
    const environment = state.runtimeEnvironments.find(
      (entry) => entry.id === route.runtimeEnvironmentId
    )
    context.expectedEnvironmentPairingRevision =
      environment?.pairingRevision ?? environment?.createdAt
  }
  return context
}

/** A moved project's old workspace has no row; its files are the WSL host's. */
function movedImageRouteContext(
  state: Pick<RouteState, 'wslMovedProjects' | 'runtimeEnvironments'>,
  owner: string
): NativeChatImageRuntimeContext {
  const onHost = wslMovedChatHostWorkspace(state, owner)
  return (
    onHost && {
      target: stableTargetForRoute(onHost.environment.id),
      worktreeId: onHost.worktreeId,
      worktreePath: onHost.worktreePath,
      expectedExecutionHostId: 'local',
      expectedEnvironmentPairingRevision:
        onHost.environment.pairingRevision ?? onHost.environment.createdAt
    }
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
export function createNativeChatImageOwnerSelector(tabId: string) {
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
export function createNativeChatImageRuntimeContextSelector(tabId: string) {
  const selectOwner = createNativeChatImageOwnerSelector(tabId)
  let previousInputs: ReturnType<typeof selectOwner> | undefined
  let baseRoute: NativeChatImageRuntimeContext = null
  let context: NativeChatImageRuntimeContext = null
  return (state: OwnerState): NativeChatImageRuntimeContext => {
    const ownerState = selectOwner(state)
    if (!previousInputs || !shallow(previousInputs, ownerState)) {
      previousInputs = ownerState
      const unifiedTabsByWorktree =
        ownerState.owner && ownerState.floatingTab
          ? { [ownerState.owner]: [ownerState.floatingTab] }
          : {}
      baseRoute = resolveNativeChatImageRouteContext(
        {
          ...ownerState,
          unifiedTabsByWorktree,
          structuredSessionLaunchDirectoryByTabId: ownerState.pin ? { [tabId]: ownerState.pin } : {}
        },
        tabId,
        ownerState.owner
      )
    }
    const resolved = withSshExpectation(state, baseRoute)
    context = shallow(context, resolved) ? context : resolved
    return context
  }
}

export function useNativeChatImageRuntimeContext(tabId: string): NativeChatImageRuntimeContext {
  const selectContext = useMemo(() => createNativeChatImageRuntimeContextSelector(tabId), [tabId])
  return useAppStoreFields(
    [...ROUTE_FIELDS, 'tabsByWorktree', 'unifiedTabsByWorktree'],
    selectContext
  )
}

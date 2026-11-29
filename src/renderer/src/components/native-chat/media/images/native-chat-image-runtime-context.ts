import { useAppStore } from '@/store/index'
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
import {
  authorityKey,
  SELF_LOCAL_AUTHORITY
} from '../../../../../../shared/execution-host/host-authority'
import { isPathInsideOrEqual } from '../../../../../../shared/file-access/cross-platform-path'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import { findContainingWorkspaceOnHost } from '../../pane/routing/native-chat-external-workspace'
import {
  resolveNativeChatSessionFolder,
  resolveNativeChatTabDirectory
} from '../../pane/routing/native-chat-tab-directory'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { useMemo } from 'react'
import { shallow } from 'zustand/shallow'
import { firstRegisteredStructuredChatTab } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** The transcript must not read until ownership and its path are both known. */
export type NativeChatImageRuntimeContext = RuntimeFileOperationArgs | null

type OwnerState = Pick<
  AppState,
  | 'settings'
  | 'repos'
  | 'worktreesByRepo'
  | 'detectedWorktreesByRepo'
  | 'folderWorkspaces'
  | 'floatingWorkspacePath'
  | 'structuredSessionLaunchDirectoryByTabId'
  | 'projectGroups'
  | 'runtimeEnvironments'
  | 'runtimeEnvironmentCatalogHydrated'
  | 'removedRuntimeEnvironmentIds'
  | 'sshConnectionStates'
  | 'sshStateByEnvironment'
  | 'activeWorktreeId'
  | 'activeWorkspaceExecutionHostId'
  | 'restoredRuntimeHostIdByWorkspaceSessionKey'
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
>

type RouteState = Omit<OwnerState, 'tabsByWorktree' | 'unifiedTabsByWorktree'>

// Catalog routing is independent of the addressed launch pin and SSH generation.
function selectNativeChatImageRouteState(state: AppState) {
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
  const ownerWorktreePath = resolveNativeChatTabDirectory(state, tabId, owner, executionHostId)
  if (!ownerWorktreePath) {
    return null
  }
  const catalogState = {
    ...state,
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null
  }
  const ownerAuthorityMatch = isFloatingWorkspaceId(owner)
    ? ({ kind: 'resolved', owner: SELF_LOCAL_AUTHORITY } as const)
    : resolveOwner(catalogState, { workspaceId: owner, hostId: executionHostId })
  if (ownerAuthorityMatch.kind !== 'resolved') {
    return null
  }
  const ownerAuthority = ownerAuthorityMatch.owner
  const sessionFolder = resolveNativeChatSessionFolder(state, tabId, owner)
  const externalWorkspace =
    sessionFolder && !isPathInsideOrEqual(ownerWorktreePath, sessionFolder)
      ? findContainingWorkspaceOnHost(state, ownerAuthority, sessionFolder)
      : null
  const workspaceId = externalWorkspace ? externalWorkspace.worktreeId : owner
  const worktreePath = externalWorkspace ? externalWorkspace.rootPath : ownerWorktreePath
  const effectiveRoute = externalWorkspace ? externalWorkspace.route : route
  const effectiveHostId =
    effectiveRoute.executionHostId ??
    (effectiveRoute.runtimeEnvironmentId
      ? toRuntimeExecutionHostId(effectiveRoute.runtimeEnvironmentId)
      : executionHostId)
  const match = externalWorkspace
    ? resolveOwner(catalogState, { workspaceId, hostId: effectiveHostId })
    : ownerAuthorityMatch
  const authority = match.kind === 'resolved' ? match.owner : undefined
  if (
    !authority ||
    authorityKey(authority) !== authorityKey(ownerAuthority) ||
    (authority.endpoint.kind === 'environment' ? authority.endpoint.environmentId : null) !==
      effectiveRoute.runtimeEnvironmentId
  ) {
    return null
  }
  const host = parseExecutionHostId(authority.at)
  // Why: an `ssh:` host is served only through its paired server; without one there is no route.
  if (!host || (host.kind === 'ssh' && !effectiveRoute.runtimeEnvironmentId)) {
    return null
  }
  const context: RuntimeFileOperationArgs = {
    target: stableTargetForRoute(effectiveRoute.runtimeEnvironmentId),
    worktreeId: workspaceId,
    worktreePath,
    expectedExecutionHostId: host.kind === 'ssh' ? host.id : 'local'
  }
  if (effectiveRoute.runtimeEnvironmentId) {
    const environment = state.runtimeEnvironments.find(
      (entry) => entry.id === effectiveRoute.runtimeEnvironmentId
    )
    context.expectedEnvironmentPairingRevision =
      environment?.pairingRevision ?? environment?.createdAt
  }
  return context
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

/** Floating and external-workingDirectory pins are addressed by both tab and session identity. */
export function createNativeChatImageOwnerSelector(tabId: string) {
  const selectOwner = createNativeChatTabOwnerSelector(tabId)
  return (state: AppState) => {
    const owner = selectOwner(state)
    const structuredTab = owner
      ? firstRegisteredStructuredChatTab(state.unifiedTabsByWorktree[owner], tabId)
      : undefined
    return {
      ...selectNativeChatImageRouteState(state),
      owner,
      structuredTab,
      pin: structuredTab ? state.structuredSessionLaunchDirectoryByTabId[tabId] : undefined
    }
  }
}

/** Keep equal resolved contexts stable without re-deriving routes for unrelated owner inputs. */
export function createNativeChatImageRuntimeContextSelector(tabId: string) {
  const selectOwner = createNativeChatImageOwnerSelector(tabId)
  let previousInputs: ReturnType<typeof selectOwner> | undefined
  let baseRoute: NativeChatImageRuntimeContext = null
  let context: NativeChatImageRuntimeContext = null
  return (state: AppState): NativeChatImageRuntimeContext => {
    const ownerState = selectOwner(state)
    if (!previousInputs || !shallow(previousInputs, ownerState)) {
      previousInputs = ownerState
      const unifiedTabsByWorktree =
        ownerState.owner && ownerState.structuredTab
          ? { [ownerState.owner]: [ownerState.structuredTab] }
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
  return useAppStore(selectContext)
}

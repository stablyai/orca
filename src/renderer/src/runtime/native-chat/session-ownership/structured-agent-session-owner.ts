import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { isTwinWorkspace, namedHostForOwnerRef } from '@/lib/workspace/ownership/resolve-owner'
import { recordedWorkspaceOwner } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '../local-sessions/local-structured-session-owner'
import { runtimeRpcTargetForAuthorityKey } from '../../rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/**
 * The one mapping from a chat's owning host to the runtime that serves it. Null for an owner no
 * runtime serves: an SSH host, or the catalog's unresolved-owner sentinel.
 */
export function structuredAgentSessionTargetForHost(
  executionHostId: unknown
): RuntimeClientTarget | null {
  // Render reads unchecked tab and wire stamps: a non-string owner has no runtime, not a crash.
  const host = typeof executionHostId === 'string' ? parseExecutionHostId(executionHostId) : null
  return host ? runtimeRpcTargetForAuthorityKey(host.id) : null
}

/**
 * The host that would own a new structured chat in this workspace: the one every other operation
 * on it routes to. Worktree ids (`repoId::path`) repeat across hosts, so an id two hosts publish is
 * refused unless the active workspace's host selection qualifies it, and so is an owner no runtime
 * serves; neither falls back to this machine.
 */
export function resolveStructuredAgentSessionOwner(
  state: WorktreeRuntimeOwnerState,
  worktreeId: string
): ExecutionHostId | null {
  // Owner resolution detects folder twins and active twins lacking host choice; default-local fallback would misroute them.
  if (
    !namedHostForOwnerRef(state, { workspaceId: worktreeId }) &&
    isTwinWorkspace(state, worktreeId)
  ) {
    return null
  }
  const executionHostId = getExecutionHostIdForWorktree(state, worktreeId)
  return structuredAgentSessionTargetForHost(executionHostId) ? executionHostId : null
}

/**
 * Where an existing chat lives: the host stamped on its tab when it was launched or mirrored. A tab
 * from before that stamp existed resolves from its workspace; null when neither names a runtime.
 */
export function structuredAgentSessionTargetForTab(
  state: WorktreeRuntimeOwnerState,
  tab: Pick<Tab, 'worktreeId' | 'executionHostId'>
): RuntimeClientTarget | null {
  return structuredAgentSessionTargetForHost(structuredAgentSessionOwnerForTab(state, tab))
}

/** The host recorded for an existing chat, as a string a store selector can compare. */
export function structuredAgentSessionOwnerForTab(
  state: WorktreeRuntimeOwnerState,
  tab: Pick<Tab, 'worktreeId' | 'executionHostId'>
): ExecutionHostId | null {
  return tab.executionHostId ?? resolveStructuredAgentSessionOwner(state, tab.worktreeId)
}

/** Automatic transfer cannot treat a selected twin or the routing default as ownership evidence. */
export function legacyStructuredChatRenameOwner(
  state: WorktreeRuntimeOwnerState,
  tab: Pick<Tab, 'worktreeId' | 'executionHostId'>
): ExecutionHostId | null {
  if (tab.executionHostId) {
    return tab.executionHostId
  }
  const host = recordedWorkspaceOwner(state, tab.worktreeId)
  return host && structuredAgentSessionTargetForHost(host) ? host : null
}

/** Catalog inputs independent of the user's current workspace selection. */
export function structuredAgentSessionCatalogOwnerInputs(
  state: WorktreeRuntimeOwnerState
): unknown[] {
  return [
    state.repos,
    selectWorktreesByRepo(state),
    selectDetectedWorktreesByRepo(state),
    selectFolderWorkspaces(state),
    state.projectGroups,
    state.runtimeEnvironments,
    state.runtimeEnvironmentCatalogHydrated,
    state.wslMovedProjects
  ]
}

/** Narrow copy of owner inputs so memoized selectors never retain full store snapshots. */
export function snapshotStructuredAgentSessionOwnerInputs(
  state: WorktreeRuntimeOwnerState
): WorktreeRuntimeOwnerState {
  return {
    repos: state.repos,
    worktreesByRepo: selectWorktreesByRepo(state),
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: state.projectGroups,
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated,
    settings: state.settings,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds,
    wslMovedProjects: state.wslMovedProjects,
    activeWorktreeId: state.activeWorktreeId,
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId
  }
}

/** Zero-allocation equality check matching `structuredAgentSessionOwnerInputs`. */
export function sameStructuredAgentSessionOwnerInputs(
  left: WorktreeRuntimeOwnerState,
  right: WorktreeRuntimeOwnerState
): boolean {
  return (
    left.repos === right.repos &&
    selectWorktreesByRepo(left) === selectWorktreesByRepo(right) &&
    selectDetectedWorktreesByRepo(left) === selectDetectedWorktreesByRepo(right) &&
    selectFolderWorkspaces(left) === selectFolderWorkspaces(right) &&
    left.projectGroups === right.projectGroups &&
    left.runtimeEnvironments === right.runtimeEnvironments &&
    left.runtimeEnvironmentCatalogHydrated === right.runtimeEnvironmentCatalogHydrated &&
    left.settings === right.settings &&
    left.restoredRuntimeHostIdByWorkspaceSessionKey ===
      right.restoredRuntimeHostIdByWorkspaceSessionKey &&
    left.removedRuntimeEnvironmentIds === right.removedRuntimeEnvironmentIds &&
    left.wslMovedProjects === right.wslMovedProjects &&
    left.activeWorktreeId === right.activeWorktreeId &&
    left.activeWorkspaceExecutionHostId === right.activeWorkspaceExecutionHostId
  )
}

/** Inputs to the legacy workspace-owner resolver, compared before scanning chat tabs. */
export function structuredAgentSessionOwnerInputs(
  state: WorktreeRuntimeOwnerState,
  worktreeOwners: unknown = selectWorktreesByRepo(state)
): unknown[] {
  return [
    state.repos,
    worktreeOwners,
    selectDetectedWorktreesByRepo(state),
    selectFolderWorkspaces(state),
    state.projectGroups,
    state.runtimeEnvironments,
    state.runtimeEnvironmentCatalogHydrated,
    state.settings,
    state.restoredRuntimeHostIdByWorkspaceSessionKey,
    state.removedRuntimeEnvironmentIds,
    state.wslMovedProjects,
    state.activeWorktreeId,
    state.activeWorkspaceExecutionHostId
  ]
}

/** The host a runtime target serves, for bookkeeping keyed by host. */
export function executionHostIdForStructuredTarget(target: RuntimeClientTarget): ExecutionHostId {
  return target.kind === 'local'
    ? LOCAL_EXECUTION_HOST_ID
    : toRuntimeExecutionHostId(target.environmentId)
}

/** The focus-intent owner key the tab sync for `target` resolves intents under. */
export function structuredAgentSessionFocusOwner(target: RuntimeClientTarget): {
  environmentId: string
} {
  return {
    environmentId: target.kind === 'local' ? LOCAL_STRUCTURED_SESSION_OWNER : target.environmentId
  }
}

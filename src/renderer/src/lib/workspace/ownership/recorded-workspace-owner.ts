import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { authorityKey } from '../../../../../shared/execution-host/host-authority'
import { resolveOwner } from './resolve-owner'
import type { WorktreeRuntimeOwnerState } from './worktree-runtime-owner-state'

/**
 * The one host this app's records name as the workspace's owner, for a tab saved before tabs carried
 * a host. A twin the user selected and the routing default are not ownership evidence: null instead.
 */
export function recordedWorkspaceOwner(
  state: WorktreeRuntimeOwnerState,
  workspaceId: string
): ExecutionHostId | null {
  const owner = resolveOwner(
    {
      repos: state.repos,
      settings: state.settings,
      worktreesByRepo: selectWorktreesByRepo(state),
      detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
      folderWorkspaces: selectFolderWorkspaces(state),
      projectGroups: state.projectGroups,
      runtimeEnvironments: state.runtimeEnvironments,
      runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated,
      removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds
    },
    { workspaceId }
  )
  return owner.kind === 'resolved'
    ? (parseExecutionHostId(authorityKey(owner.owner))?.id ?? null)
    : null
}

/**
 * Whether this app's records prove it owns the workspace, so its chats saved without a host are its own.
 * Startup lists this app's records before other hosts'; a session restored onto another host stays that
 * host's until its records arrive and hydration clears the hint, so this app cannot claim it meanwhile.
 */
export function workspaceIsProvenLocal(
  state: WorktreeRuntimeOwnerState,
  workspaceId: string
): boolean {
  const restoredHost = state.restoredRuntimeHostIdByWorkspaceSessionKey?.[workspaceId]
  return (
    (!restoredHost || restoredHost === LOCAL_EXECUTION_HOST_ID) &&
    recordedWorkspaceOwner(state, workspaceId) === LOCAL_EXECUTION_HOST_ID
  )
}

/** Whether the workspace's chats saved without a host are this app's; asked at most once. */
export function hostlessChatsAreLocal(
  state: WorktreeRuntimeOwnerState,
  workspaceId: string
): () => boolean {
  let local: boolean | undefined
  return () => (local ??= workspaceIsProvenLocal(state, workspaceId))
}

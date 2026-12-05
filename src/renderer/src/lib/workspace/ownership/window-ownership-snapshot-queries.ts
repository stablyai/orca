import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot,
  type WindowWorkspaceRef,
  type WorkspaceIdentity
} from '../../../../../shared/window-ownership/window-claims'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity,
  parseWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'

export function ownerWindowKeyOfProject(
  hostId: ExecutionHostId,
  repoId: string,
  snapshot: WindowOwnershipSnapshot
): string {
  for (const entry of snapshot.claims) {
    for (const claim of entry.claims) {
      if (claim.kind === 'project' && claim.hostId === hostId && claim.repoId === repoId) {
        return entry.windowKey
      }
    }
  }
  return MAIN_WINDOW_KEY
}

export function workspaceRefForRenderer(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null
): WindowWorkspaceRef {
  if (isWorktreeHostIdentity(workspaceKey)) {
    const parsed = parseWorktreeHostIdentity(workspaceKey)
    if (parsed) {
      return {
        hostId:
          getExecutionHostIdFromWorktreeHostIdentity(parsed) ??
          executionHostId ??
          LOCAL_EXECUTION_HOST_ID,
        workspaceKey: getWorktreeIdFromHostIdentity(parsed)
      }
    }
  }
  return {
    hostId: executionHostId ?? LOCAL_EXECUTION_HOST_ID,
    workspaceKey
  }
}

export function workspaceIdentityForRenderer(
  workspaceKey: string,
  executionHostId?: ExecutionHostId | null
): WorkspaceIdentity {
  const ref = workspaceRefForRenderer(workspaceKey, executionHostId)
  return workspaceIdentityOf(ref.hostId, ref.workspaceKey)
}

export function ownerWindowKeyOfWorkspace(
  workspaceKey: string,
  executionHostId: ExecutionHostId | null | undefined,
  snapshot: WindowOwnershipSnapshot
): string {
  const identity = workspaceIdentityForRenderer(workspaceKey, executionHostId)
  return snapshot.ownerByWorkspace[identity] ?? MAIN_WINDOW_KEY
}

/** Tab-level owner lookup (renderer mirror of main's ownerOfTab). */
export function ownerWindowKeyOfTab(
  workspaceKey: string,
  tabId: string | null | undefined,
  executionHostId: ExecutionHostId | null | undefined,
  snapshot: WindowOwnershipSnapshot
): string {
  if (tabId) {
    const entries =
      snapshot.splitByWorkspace?.[workspaceIdentityForRenderer(workspaceKey, executionHostId)]
    const match = entries?.find((entry) => entry.tabIds.includes(tabId))
    if (match) {
      return match.windowKey
    }
  }
  return ownerWindowKeyOfWorkspace(workspaceKey, executionHostId, snapshot)
}

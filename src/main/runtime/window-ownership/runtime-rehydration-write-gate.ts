import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimeRehydrationBarrier } from './runtime-rehydration-barrier'
import {
  collectOwnedTabAndLeafIds,
  isOwnedBySender,
  type WorkspaceOwnerLookup
} from './window-view-record-fence'
import type { WorkspaceShareLookup } from './window-view-split-fence'

const UNHYDRATED_DROP_SENTINEL = '__orca_unhydrated_workspace__'

/** Build workspace/tab predicates that only allow dropping stored entries for hydrated workspaces. */
export function buildCanDropHelpers(params: {
  readonly stored: WorkspaceSessionState
  readonly incomingTabsByWorktree: WorkspaceSessionState['tabsByWorktree'] | undefined
  readonly ownerOf: WorkspaceOwnerLookup
  readonly senderWindowKey: string
  readonly partition: ExecutionHostId
  readonly canDropStoredWorkspace?: (workspace: WorkspaceIdentity) => boolean
  readonly shareOf?: WorkspaceShareLookup
}): {
  readonly canDropOwnerOf?: WorkspaceOwnerLookup
  readonly canDropWorkspace?: (ws: string) => boolean
  readonly canDropTab?: (tabId: string) => boolean
} {
  const {
    canDropStoredWorkspace,
    ownerOf,
    senderWindowKey,
    partition,
    stored,
    incomingTabsByWorktree,
    shareOf
  } = params
  if (!canDropStoredWorkspace) {
    return {}
  }
  const canDropOwnerOf: WorkspaceOwnerLookup = (ws) =>
    canDropStoredWorkspace(ws) ? ownerOf(ws) : UNHYDRATED_DROP_SENTINEL
  const canDropWorkspace = (ws: string): boolean =>
    isOwnedBySender(canDropOwnerOf, senderWindowKey, partition, ws)
  let droppableTabIdsCache: Set<string> | null = null
  const canDropTab = (id: string): boolean => {
    droppableTabIdsCache ??= collectOwnedTabAndLeafIds(
      stored,
      canDropOwnerOf,
      senderWindowKey,
      partition,
      incomingTabsByWorktree,
      shareOf
    ).ownedTabIds
    return droppableTabIdsCache.has(id)
  }
  return { canDropOwnerOf, canDropWorkspace, canDropTab }
}

export type RuntimeRehydrationReader = Pick<
  RuntimeRehydrationBarrier,
  'isAwaitingRehydration' | 'hasPendingRehydration'
> &
  Partial<Pick<RuntimeRehydrationBarrier, 'isWorkspaceUnhydrated' | 'hasUnhydratedWorkspaces'>>

const PENDING_REHYDRATION_OWNER_SENTINEL = '__orca_pending_rehydration__'

/**
 * Resolve the effective ownership lookup, split share, secondary-claims flag, and unhydrated-omission
 * guard for a session write, rejecting writes to moved-in workspaces until rehydrated and preventing
 * omissions from dropping stored entries for workspaces the window never hydrated.
 */
export function resolveSessionWriteOwnerGate(params: {
  readonly senderWindowKey: string
  readonly hostId: string | null | undefined
  readonly ownerOf: (workspace: WorkspaceIdentity) => string
  readonly shareOf?: WorkspaceShareLookup
  readonly hasSecondaryClaims: boolean | undefined
  readonly runtimeRehydration?: RuntimeRehydrationReader
}): {
  readonly ownerOf: (workspace: WorkspaceIdentity) => string
  readonly shareOf?: WorkspaceShareLookup
  readonly hasSecondaryOrBarrier: boolean | undefined
  readonly canDropStoredWorkspace?: (workspace: WorkspaceIdentity) => boolean
} {
  const awaiting =
    params.runtimeRehydration?.hasPendingRehydration(params.senderWindowKey, params.hostId) === true
  const hasUnhydrated =
    params.runtimeRehydration?.hasUnhydratedWorkspaces?.(params.senderWindowKey, params.hostId) ===
    true
  if (!awaiting && !hasUnhydrated) {
    return {
      ownerOf: params.ownerOf,
      ...(params.shareOf ? { shareOf: params.shareOf } : {}),
      hasSecondaryOrBarrier: params.hasSecondaryClaims
    }
  }
  const canDropStoredWorkspace =
    hasUnhydrated && params.runtimeRehydration?.isWorkspaceUnhydrated
      ? (ws: WorkspaceIdentity) =>
          !params.runtimeRehydration!.isWorkspaceUnhydrated!(params.senderWindowKey, ws)
      : undefined
  const shareOf: WorkspaceShareLookup | undefined = params.shareOf
    ? awaiting
      ? (windowKey, ws) =>
          params.runtimeRehydration?.isAwaitingRehydration(windowKey, ws)
            ? { kind: 'none' }
            : params.shareOf!(windowKey, ws)
      : params.shareOf
    : undefined
  return {
    ownerOf: awaiting
      ? (ws) =>
          params.runtimeRehydration?.isAwaitingRehydration(params.senderWindowKey, ws)
            ? PENDING_REHYDRATION_OWNER_SENTINEL
            : params.ownerOf(ws)
      : params.ownerOf,
    ...(shareOf ? { shareOf } : {}),
    hasSecondaryOrBarrier: true,
    ...(canDropStoredWorkspace ? { canDropStoredWorkspace } : {})
  }
}

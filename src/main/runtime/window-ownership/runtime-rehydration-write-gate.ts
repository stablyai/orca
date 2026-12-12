import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { RuntimeRehydrationBarrier } from './runtime-rehydration-barrier'

export type RuntimeRehydrationReader = Pick<
  RuntimeRehydrationBarrier,
  'isAwaitingRehydration' | 'hasPendingRehydration'
> &
  Partial<Pick<RuntimeRehydrationBarrier, 'isWorkspaceUnhydrated' | 'hasUnhydratedWorkspaces'>>

const PENDING_REHYDRATION_OWNER_SENTINEL = '__orca_pending_rehydration__'

/**
 * Resolve the effective ownership lookup, secondary-claims flag, and unhydrated-omission guard for
 * a session write, rejecting writes to moved-in workspaces until rehydrated and preventing omissions
 * from dropping stored entries for workspaces the window never hydrated.
 */
export function resolveSessionWriteOwnerGate(params: {
  readonly senderWindowKey: string
  readonly hostId: string | null | undefined
  readonly ownerOf: (workspace: WorkspaceIdentity) => string
  readonly hasSecondaryClaims: boolean | undefined
  readonly runtimeRehydration?: RuntimeRehydrationReader
}): {
  readonly ownerOf: (workspace: WorkspaceIdentity) => string
  readonly hasSecondaryOrBarrier: boolean | undefined
  readonly canDropStoredWorkspace?: (workspace: WorkspaceIdentity) => boolean
} {
  const awaiting =
    params.runtimeRehydration?.hasPendingRehydration(params.senderWindowKey, params.hostId) === true
  const hasUnhydrated =
    params.runtimeRehydration?.hasUnhydratedWorkspaces?.(params.senderWindowKey, params.hostId) ===
    true
  if (!awaiting && !hasUnhydrated) {
    return { ownerOf: params.ownerOf, hasSecondaryOrBarrier: params.hasSecondaryClaims }
  }
  const canDropStoredWorkspace =
    hasUnhydrated && params.runtimeRehydration?.isWorkspaceUnhydrated
      ? (ws: WorkspaceIdentity) =>
          !params.runtimeRehydration!.isWorkspaceUnhydrated!(params.senderWindowKey, ws)
      : undefined
  return {
    ownerOf: awaiting
      ? (ws) =>
          params.runtimeRehydration?.isAwaitingRehydration(params.senderWindowKey, ws)
            ? PENDING_REHYDRATION_OWNER_SENTINEL
            : params.ownerOf(ws)
      : params.ownerOf,
    hasSecondaryOrBarrier: true,
    ...(canDropStoredWorkspace ? { canDropStoredWorkspace } : {})
  }
}

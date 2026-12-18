import { useMemo } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { getActiveSidebarWorkspaceId } from '../../../../../../shared/workspace/identity/workspace-scope'

export type ForcedVisibleSidebarRows = {
  forcedVisibleWorktreeIds?: readonly string[]
  forcedVisibleWorktreeIdentities?: readonly string[]
}

// Every field findKnownWorktreeById reads, so a row arriving after activation still resolves.
const ACTIVE_IDENTITY_FIELDS = [
  'activeWorkspaceKey',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'worktreesByRepo',
  'folderWorkspaces',
  'repos',
  'projectGroups',
  'detectedWorktreesByRepo',
  'floatingWorkspacePath'
] as const

function selectActiveWorktreeIdentity(
  state: Pick<AppState, (typeof ACTIVE_IDENTITY_FIELDS)[number]>
): string | null {
  const id = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
  const worktree = id
    ? findKnownWorktreeById(state, id, state.activeWorkspaceExecutionHostId ?? undefined)
    : undefined
  return worktree ? composeWorktreeHostIdentity(worktree.hostId, worktree.id) : null
}

/** Rows listed despite the filters: the agent send target, and the active workspace while it stays active. */
export function useForcedVisibleSidebarRows(
  agentSendTargetWorktreeId: string | null
): ForcedVisibleSidebarRows {
  const activeIdentity = useAppStoreFields(ACTIVE_IDENTITY_FIELDS, selectActiveWorktreeIdentity)
  return useMemo(
    () => ({
      forcedVisibleWorktreeIds: agentSendTargetWorktreeId ? [agentSendTargetWorktreeId] : undefined,
      forcedVisibleWorktreeIdentities: activeIdentity ? [activeIdentity] : undefined
    }),
    [agentSendTargetWorktreeId, activeIdentity]
  )
}

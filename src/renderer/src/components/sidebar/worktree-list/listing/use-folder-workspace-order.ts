import { useMemo, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { orderFolderWorkspaces } from '../../../../../../shared/sidebar-list/folders/folder-workspace-order'
import type { WorkspaceSortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import { rankFolderWorkspaces } from './rank-folder-workspaces'
import { useOrderHeldWhileEngaged } from './use-order-hold'
import { useReusedArrayIdentity } from '@/lib/list-interaction/use-reused-array-identity'

type FolderRanking = {
  epoch: number
  records: readonly unknown[]
  sortBy: WorkspaceSortBy
  identities: string[]
}

// Takes the epoch so React Compiler re-ranks on it; the live store state read here is invisible to its cache.
function rankAtEpoch(
  folderWorkspaces: readonly FolderWorkspace[],
  key: Omit<FolderRanking, 'identities'>
): FolderRanking {
  return {
    ...key,
    identities: rankFolderWorkspaces(folderWorkspaces, key.sortBy, useAppStore.getState())
  }
}

/** Folder workspaces in Sort by order; they settle and hold with the worktree rows. */
export function useFolderWorkspaceOrder(
  folderWorkspaces: readonly FolderWorkspace[],
  sortBy: WorkspaceSortBy
): readonly FolderWorkspace[] {
  const activityOrder = sortBy === 'recent' || sortBy === 'smart'
  const settledSortEpoch = useAppStoreKeyWhen(
    activityOrder && folderWorkspaces.length > 1,
    'settledSortEpoch',
    (epoch) => epoch,
    0
  )
  const identities = useReusedArrayIdentity(
    useMemo(() => folderWorkspaces.map(getFolderWorkspaceHostIdentity), [folderWorkspaces])
  )
  // Recent and Smart wait for the settled epoch, except for added or removed rows; host stamps never settle.
  const settles = !ORCA_SIDEBAR_INPUTS_IS_MAIN && activityOrder
  const records = settles ? identities : folderWorkspaces
  const [ranked, setRanked] = useState<FolderRanking | null>(null)
  let current = ranked
  if (
    current === null ||
    current.epoch !== settledSortEpoch ||
    current.records !== records ||
    current.sortBy !== sortBy
  ) {
    current = rankAtEpoch(folderWorkspaces, { epoch: settledSortEpoch, records, sortBy })
    setRanked(current)
  }
  const shownIdentities = useOrderHeldWhileEngaged(current.identities, sortBy)
  return useMemo(
    () => orderFolderWorkspaces(folderWorkspaces, shownIdentities),
    [folderWorkspaces, shownIdentities]
  )
}

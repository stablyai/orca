import { useCallback } from 'react'
import { selectFolderWorkspaceOnHost } from '@/store/folder-workspaces/folder-workspace-record-index'
import { useShallow } from '@/store/shallow'
import type { AppState } from '@/store/types'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import type { LineageChildRef } from '#shared/sidebar-list/row-types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

const unreadFields = ['worktreesByRepo', 'folderWorkspaces', 'repos', 'projectGroups'] as const
const NO_REFS: readonly LineageChildRef[] = []

function isRefUnread(
  state: Pick<AppState, (typeof unreadFields)[number]>,
  { id, hostId }: LineageChildRef
): boolean {
  const scope = parseWorkspaceKey(id)
  if (scope?.type === 'folder') {
    return selectFolderWorkspaceOnHost(state, scope.folderWorkspaceId, hostId)?.isUnread === true
  }
  // Rows from before host stamping carry no host.
  const row =
    getWorktreeOnHostFromState(state, id, hostId) ??
    getWorktreeOnHostFromState(state, id, undefined)
  return row?.isUnread === true
}

/** The refs whose workspace carries the unread flag. Read from the store: the row plan's copies can lag it. */
export function useUnreadWorktreeRefs(
  refs: readonly LineageChildRef[]
): readonly LineageChildRef[] {
  const select = useCallback(
    (state: Pick<AppState, (typeof unreadFields)[number]>) =>
      refs.filter((ref) => isRefUnread(state, ref)),
    [refs]
  )
  return useAppStoreFieldsWhen(refs.length > 0, unreadFields, useShallow(select), NO_REFS)
}

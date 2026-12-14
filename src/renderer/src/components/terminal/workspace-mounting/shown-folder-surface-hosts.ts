import { useEffect } from 'react'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { appStoreActions } from '@/store/actions'
import type { AppState } from '../../../store/types'

/** Hosts of the grid view's unfocused folder cells; a string key, so focus moves keep the projection when nothing changes. */
export function selectShownFolderHostsKey(
  state: Pick<
    AppState,
    'activeWorktreeId' | 'workspaceGridViewMemberIds' | 'workspaceGridViewHostIdById'
  >
): string {
  const { activeWorktreeId, workspaceGridViewMemberIds, workspaceGridViewHostIdById } = state
  if (!activeWorktreeId || !workspaceGridViewMemberIds.includes(activeWorktreeId)) {
    return ''
  }
  const entries: [string, ExecutionHostId][] = []
  for (const id of workspaceGridViewMemberIds) {
    const hostId = workspaceGridViewHostIdById[id]
    if (hostId && id !== activeWorktreeId && parseWorkspaceKey(id)?.type === 'folder') {
      entries.push([id, hostId])
    }
  }
  return entries.length > 0 ? JSON.stringify(entries) : ''
}

export function parseShownFolderHostsKey(
  key: string
): ReadonlyMap<string, ExecutionHostId> | undefined {
  if (!key) {
    return undefined
  }
  const entries: [string, ExecutionHostId][] = JSON.parse(key)
  return new Map(entries)
}

/** Records the focused grid view member's host, so its cell keeps that host after focus moves on. */
export function useRememberGridViewMemberHost(
  activeWorkspaceId: string | null,
  resolvedHostId: ExecutionHostId | null,
  gridViewMemberIds: readonly string[]
): void {
  useEffect(() => {
    if (activeWorkspaceId && resolvedHostId && gridViewMemberIds.includes(activeWorkspaceId)) {
      appStoreActions.rememberWorkspaceGridViewHost(activeWorkspaceId, resolvedHostId)
    }
  }, [activeWorkspaceId, resolvedHostId, gridViewMemberIds])
}

import { useEffect } from 'react'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { appStoreActions } from '@/store/actions'
import type { AppState } from '../../../store/types'

/**
 * Hosts of the grid view's folder members other than the active workspace. A member stays mounted
 * while off screen, so the host applies until it leaves the grid view, not only while it is shown.
 * A string key, so switches that change nothing keep the projection.
 */
export function selectGridViewFolderHostsKey(
  state: Pick<
    AppState,
    'activeWorktreeId' | 'workspaceGridViewMemberIds' | 'workspaceGridViewHostIdById'
  >
): string {
  const { activeWorktreeId, workspaceGridViewMemberIds, workspaceGridViewHostIdById } = state
  const entries: [string, ExecutionHostId][] = []
  for (const id of workspaceGridViewMemberIds) {
    const hostId = workspaceGridViewHostIdById[id]
    if (hostId && id !== activeWorktreeId && parseWorkspaceKey(id)?.type === 'folder') {
      entries.push([id, hostId])
    }
  }
  return entries.length > 0 ? JSON.stringify(entries) : ''
}

export function parseGridViewFolderHostsKey(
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

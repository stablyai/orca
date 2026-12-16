import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

/** The terminal tab each split group of a shown grid cell has on screen, by terminal id. */
export function shownCellTerminalTabIds(
  shownWorkspaceIds: Iterable<string>,
  groupsByWorktree: Record<string, readonly TabGroup[] | undefined>,
  unifiedTabsByWorktree: Record<string, readonly Tab[] | undefined>
): string[] {
  const ids: string[] = []
  for (const workspaceId of shownWorkspaceIds) {
    const tabs = unifiedTabsByWorktree[workspaceId] ?? []
    for (const group of groupsByWorktree[workspaceId] ?? []) {
      const tab = tabs.find((candidate) => candidate.id === group.activeTabId)
      if (tab?.contentType === 'terminal') {
        ids.push(tab.entityId)
      }
    }
  }
  return ids
}

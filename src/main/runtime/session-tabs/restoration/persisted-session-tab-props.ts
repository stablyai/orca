import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

/** Props a window persists on a unified tab, found by tab id or its content entity. */
export function persistedUnifiedSessionTabProps(
  session: WorkspaceSessionState | null | undefined,
  worktreeId: string,
  tabId: string
): Pick<Tab, 'color' | 'isPinned' | 'cluster'> | null {
  const tab =
    session?.unifiedTabs?.[worktreeId]?.find(
      (candidate) => candidate.id === tabId || candidate.entityId === tabId
    ) ?? null
  return tab ? { color: tab.color, isPinned: tab.isPinned, cluster: tab.cluster } : null
}

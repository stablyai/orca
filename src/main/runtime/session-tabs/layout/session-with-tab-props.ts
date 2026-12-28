import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { SessionTabProps } from '../chat/structured-session-tab-rename'

/** The session with a tab's color, pin and view mode saved; null when it saves no such tab. */
export function sessionWithTabProps(
  session: WorkspaceSessionState,
  worktreeId: string,
  { hostTabId, savedTabId }: { hostTabId: string; savedTabId: string },
  { color, isPinned, viewMode }: SessionTabProps
): WorkspaceSessionState | null {
  const barProps = {
    ...(color !== undefined ? { color } : {}),
    ...(isPinned !== undefined ? { isPinned } : {})
  }
  const terminalProps = { ...barProps, ...(viewMode !== undefined ? { viewMode } : {}) }
  const terminalTabs = withProps(
    session.tabsByWorktree[worktreeId],
    (tab) => tab.id === hostTabId,
    terminalProps
  )
  const barTabs = withProps(
    session.unifiedTabs?.[worktreeId],
    (tab) => tab.id === savedTabId || tab.entityId === savedTabId,
    barProps
  )
  if (!terminalTabs && !barTabs) {
    return null
  }
  return {
    ...session,
    ...(terminalTabs
      ? { tabsByWorktree: { ...session.tabsByWorktree, [worktreeId]: terminalTabs } }
      : {}),
    ...(barTabs ? { unifiedTabs: { ...session.unifiedTabs, [worktreeId]: barTabs } } : {})
  }
}

function withProps<Tab extends object>(
  tabs: readonly Tab[] | undefined,
  matches: (tab: Tab) => boolean,
  props: Partial<Tab>
): Tab[] | null {
  return tabs?.some(matches) ? tabs.map((tab) => (matches(tab) ? { ...tab, ...props } : tab)) : null
}

import type { AppState } from '@/store/types'

export function resolveActiveTabRenameTarget(
  activeWorktreeId: string | null,
  store: Pick<AppState, 'activeTabId' | 'activeTabType' | 'getActiveTab'>,
  input?: { key?: string; target: EventTarget | null }
): string | null {
  // F2 on an explorer row means that file, not the tab.
  if (
    input?.key === 'F2' &&
    input.target instanceof Element &&
    input.target.closest('[data-orca-explorer-shell]')
  ) {
    return null
  }
  if (store.activeTabType === 'terminal') {
    return store.activeTabId
  }
  if (store.activeTabType !== 'agent-session' || !activeWorktreeId) {
    return null
  }
  const activeTab = store.getActiveTab(activeWorktreeId)
  return activeTab?.contentType === 'agent-session' ? activeTab.id : null
}

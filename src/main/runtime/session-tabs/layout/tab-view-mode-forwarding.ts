import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { TabViewModeChange } from '../../../../shared/workspace-layout/tab-view-mode-change'

/** Hands a client's view switch, if any, to the window that owns the layout; throws when the window cannot take it. */
export function forwardTabViewModeToWindow(
  notifier: Pick<RuntimeNotifier, 'setTabViewMode'> | null | undefined,
  request: Partial<TabViewModeChange> & Omit<TabViewModeChange, 'viewMode'>
): void {
  const { worktreeId, tabId, viewMode } = request
  if (viewMode === undefined) {
    return
  }
  if (!notifier?.setTabViewMode?.({ worktreeId, tabId, viewMode })) {
    throw Object.assign(new Error('The desktop window that owns the layout is unreachable'), {
      code: 'capability_unsupported'
    })
  }
}

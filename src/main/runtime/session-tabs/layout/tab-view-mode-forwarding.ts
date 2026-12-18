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

/** While a desktop window owns the layout it takes a view switch only on its own; color and pin edits not at all. */
export function refuseTabPropsTheWindowCannotTake(
  notifier: Pick<RuntimeNotifier, 'setTabViewMode'> | null | undefined,
  args: { color?: unknown; isPinned?: unknown; viewMode?: unknown; customTitle?: unknown }
): void {
  const message = windowRefusalOf(notifier, args)
  if (message) {
    throw Object.assign(new Error(message), { code: 'capability_unsupported' })
  }
}

function windowRefusalOf(
  notifier: Pick<RuntimeNotifier, 'setTabViewMode'> | null | undefined,
  args: { color?: unknown; isPinned?: unknown; viewMode?: unknown; customTitle?: unknown }
): string | null {
  if (args.color !== undefined || args.isPinned !== undefined) {
    return 'Tab color and pin edits are unavailable while a desktop window owns the layout'
  }
  if (args.viewMode === undefined) {
    return null
  }
  if (!notifier?.setTabViewMode) {
    return 'View mode edits are unavailable while a desktop window owns the layout'
  }
  return args.customTitle === undefined
    ? null
    : 'Send the view switch on its own, without a rename, while a desktop window owns the layout'
}

import type { AppState } from '../../types'
import type { TabContentType } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { findTabAndWorktree } from './tab-group-state'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { locateTerminalTab } from '../../terminals/ownership/terminal-tab-location'
import { replaceTabBuckets } from '../../record-transitions/keyed-record-transitions'

/** Mirror host-tracked fields onto terminal rows: reconciliation derives unified fields there and recovery reads row ownership, so unified-only writes revert or remount hidden chat. */
export function patchTerminalTabRow(
  tabsByWorktree: Record<string, TerminalTab[]>,
  tabId: string,
  patch: Partial<Pick<TerminalTab, 'isPinned' | 'viewMode'>>
): Partial<Pick<AppState, 'tabsByWorktree'>> {
  const location = locateTerminalTab(tabsByWorktree, tabId)
  if (!location) {
    return {}
  }
  const nextTabs = tabsByWorktree[location.worktreeId].slice()
  nextTabs[location.index] = { ...location.tab, ...patch }
  return { tabsByWorktree: replaceTabBuckets(tabsByWorktree, [[location.worktreeId, nextTabs]]) }
}

// Tab kinds backed by a host session.tabs row (virtual views like room/git-graph have none and return tab_not_found).
const HOST_MIRRORED_PIN_CONTENT_TYPES: ReadonlySet<TabContentType> = new Set([
  'terminal',
  'agent-session',
  'browser',
  'editor',
  'diff'
])

// Mirror pins so reconnect/peers retain them; dynamic import avoids a static store-to-runtime dependency.
export function mirrorTabPinnedToHost(state: AppState, tabId: string, isPinned: boolean): void {
  const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
  if (
    !found ||
    !HOST_MIRRORED_PIN_CONTENT_TYPES.has(found.tab.contentType) ||
    !runtimeEnvironmentIdOrLocalUnlessTwin(state, found.worktreeId)
  ) {
    return
  }
  const worktreeId = found.worktreeId
  void import('@/runtime/hosted-terminals/actions/web-runtime-tab-properties').then(
    ({ setWebRuntimeTabProps }) => setWebRuntimeTabProps({ worktreeId, tabId, isPinned })
  )
}

// Mirror only action-originated viewMode changes; applying host snapshots must not echo RPCs.
export function mirrorTabViewModeToHost(
  state: AppState,
  tabId: string,
  viewMode: 'terminal' | 'chat'
): void {
  const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
  // Only terminal viewMode persists host-side; other kinds need no RPC.
  if (
    !found ||
    found.tab.contentType !== 'terminal' ||
    !runtimeEnvironmentIdOrLocalUnlessTwin(state, found.worktreeId)
  ) {
    return
  }
  const worktreeId = found.worktreeId
  void import('@/runtime/hosted-terminals/actions/web-runtime-tab-view-mode').then(
    ({ setWebRuntimeTabViewMode }) => setWebRuntimeTabViewMode({ worktreeId, tabId, viewMode })
  )
}

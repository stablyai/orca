// Reopen on a workspace a server's frames draw: that server's main keeps the closed-tab stack and makes the tab.

import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type {
  RuntimeReopenedClientBrowserTab,
  RuntimeSessionTabsReopenClosedResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { buildFrameDrawnTabSelectionPatch } from '@/store/slices/tabs/frame-drawn-follow-selection'
import { useAppStore } from '../../../store/index'
import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { serverLayoutApplyRoute } from '../../workspace-layout/server/server-layout-apply-routes'
import { waitForLayoutFrame } from '../../browser/creation/web-runtime-browser-frame-drawn-create'
import {
  captureRuntimeEnvironmentCall,
  captureWebSessionIntentOwner,
  isWebRuntimeSessionActive
} from '../identity/web-runtime-session-environment'
import { WEB_SESSION_TAB_RPC_TIMEOUT_MS } from './web-session-tab-rpc-timeout'
import { afterPendingEntityTabs } from '../../workspace-layout/intents/layout-owner-pending-tabs'
import { restoreRecentlyClosedTabPosition } from '@/store/slices/tabs/recently-closed-tab-position'
import {
  sendTabChangeToLayoutOwner,
  type TabChange
} from '@/store/terminals/tabs/presentation/tab-change-through-layout-owner'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'

/** 'unsupported': no server frames draw the workspace, or its server predates the method; the window's stack applies. */
export type ServerClosedTabReopen = 'reopened' | 'none' | 'failed' | 'unsupported'

export async function reopenServerClosedTab(
  environmentId: string,
  worktreeId: string,
  current: () => boolean
): Promise<ServerClosedTabReopen> {
  if (
    !serverLayoutApplyRoute(environmentId, worktreeId) ||
    !isWebRuntimeSessionActive(environmentId)
  ) {
    return 'unsupported'
  }
  const call = captureRuntimeEnvironmentCall(
    environmentId,
    captureWebSessionIntentOwner(environmentId).pairingRevision
  )
  let result: unknown
  try {
    result = unwrapRuntimeRpcResult(
      await call({
        method: 'session.tabs.reopenClosed',
        params: { worktree: toRuntimeWorktreeSelector(worktreeId) },
        timeoutMs: WEB_SESSION_TAB_RPC_TIMEOUT_MS
      })
    )
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_289)) {
      return 'unsupported'
    }
    console.warn('[closed-tab-reopen] server reopen failed:', error)
    return 'failed'
  }
  const clientTab = clientBrowserTabOf(result)
  if (clientTab) {
    reopenOwnBrowserTab(worktreeId, clientTab, current())
    return 'reopened'
  }
  if (!isReopened(result)) {
    return 'none'
  }
  await waitForLayoutFrame(result.frameSeq, environmentId)
  if (!current()) {
    return 'reopened'
  }
  // Focus is this window's own: show the tab the server's frame just drew.
  const tabId = serverLayoutApplyRoute(environmentId, worktreeId)?.desktopTabId(result.tabId)
  const state = useAppStore.getState()
  const reopenedTab = tabId
    ? state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)
    : undefined
  if (reopenedTab) {
    const patch = buildFrameDrawnTabSelectionPatch(state, worktreeId, reopenedTab)
    if (Object.keys(patch).length > 0) {
      useAppStore.setState(patch)
    }
    if (
      reopenedTab.contentType === 'terminal' &&
      useAppStore.getState().activeWorktreeId === worktreeId &&
      typeof window !== 'undefined' &&
      typeof requestAnimationFrame === 'function'
    ) {
      focusTerminalTabSurface(reopenedTab.entityId, undefined, {
        shouldFocus: () => {
          const latest = useAppStore.getState()
          const activeGroup = latest.groupsByWorktree[worktreeId]?.find(
            (group) => group.id === latest.activeGroupIdByWorktree[worktreeId]
          )
          return (
            latest.activeWorktreeId === worktreeId &&
            activeGroup?.id === reopenedTab.groupId &&
            activeGroup.activeTabId === reopenedTab.id
          )
        }
      })
    }
  }
  return 'reopened'
}

function isReopened(result: unknown): result is Extract<
  RuntimeSessionTabsReopenClosedResult,
  { reopened: true }
> & {
  frameSeq?: number
} {
  return (
    typeof result === 'object' &&
    result !== null &&
    'reopened' in result &&
    result.reopened === true &&
    'tabId' in result &&
    typeof result.tabId === 'string'
  )
}

/** This desktop's own browser tab, which its webview runs: made again here, as it was made first. */
function reopenOwnBrowserTab(
  worktreeId: string,
  tab: RuntimeReopenedClientBrowserTab,
  activate: boolean
): void {
  const state = useAppStore.getState()
  if (state.reopenClosedBrowserTab(worktreeId, tab.browserTabId, activate) || !tab.url) {
    return
  }
  // This window's own list lost it (a relaunch): open its page again with what main kept.
  const created = state.createBrowserTab(worktreeId, tab.url, {
    activate,
    browserRuntimeEnvironmentId: null,
    sessionProfileId: tab.profileId ?? null,
    ...(tab.groupId ? { targetGroupId: tab.groupId } : {}),
    // Why: a reopen returns the tab to its pane.
    placementFixed: true
  })
  afterPendingEntityTabs(worktreeId, created.id, () => {
    const latest = useAppStore.getState()
    const entry = (latest.unifiedTabsByWorktree[worktreeId] ?? []).find(
      (candidate) => candidate.contentType === 'browser' && candidate.entityId === created.id
    )
    if (!entry) {
      return
    }
    // Through main: its next frame would otherwise draw the old fields back.
    const { customTitle, color } = tab
    if (customTitle) {
      sendTabFieldThroughLayoutOwner(
        entry,
        (id) => ({ type: 'renameTab', tabId: id, kind: 'custom', title: customTitle }),
        () => useAppStore.getState().setTabCustomLabel(entry.id, customTitle)
      )
    }
    if (color) {
      sendTabFieldThroughLayoutOwner(
        entry,
        (id) => ({ type: 'setTabProps', tabId: id, color }),
        () => useAppStore.getState().setUnifiedTabColor(entry.id, color)
      )
    }
    restoreRecentlyClosedTabPosition(useAppStore.getState, worktreeId, created.id, {
      ...(tab.groupId ? { groupId: tab.groupId } : {}),
      ...(tab.index !== undefined ? { groupIndex: tab.index } : {}),
      ...(tab.isPinned ? { isPinned: true } : {})
    })
  })
}

function sendTabFieldThroughLayoutOwner(tab: Tab, change: TabChange, local: () => void): void {
  if (!sendTabChangeToLayoutOwner(useAppStore.getState(), tab, change, local)) {
    local()
  }
}

function clientBrowserTabOf(result: unknown): RuntimeReopenedClientBrowserTab | null {
  if (
    typeof result !== 'object' ||
    result === null ||
    !('reopened' in result) ||
    result.reopened !== 'client' ||
    !('browser' in result)
  ) {
    return null
  }
  const { browser } = result
  return typeof browser === 'object' &&
    browser !== null &&
    'browserTabId' in browser &&
    typeof browser.browserTabId === 'string' &&
    'url' in browser &&
    typeof browser.url === 'string'
    ? {
        browserTabId: browser.browserTabId,
        url: browser.url,
        ...('profileId' in browser && typeof browser.profileId === 'string'
          ? { profileId: browser.profileId }
          : {}),
        ...('groupId' in browser && typeof browser.groupId === 'string'
          ? { groupId: browser.groupId }
          : {}),
        ...('index' in browser && typeof browser.index === 'number'
          ? { index: browser.index }
          : {}),
        ...('customTitle' in browser && typeof browser.customTitle === 'string'
          ? { customTitle: browser.customTitle }
          : {}),
        ...('color' in browser && typeof browser.color === 'string'
          ? { color: browser.color }
          : {}),
        ...('isPinned' in browser && browser.isPinned === true ? { isPinned: true as const } : {})
      }
    : null
}

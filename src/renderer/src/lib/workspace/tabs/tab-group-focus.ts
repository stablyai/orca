import { requestBrowserFocus } from '@/components/browser-pane/host-guest/input/browser-focus'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { getTabGroupBodyElement } from '@/components/tab-group/drag/tab-group-panel-split-target'
import { getEffectiveLayoutForWorktree } from '@/components/terminal/workspace-mounting/split-group-mount'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { isBlankBrowserUrl } from '@/lib/browser/palette/browser-palette-search'
import { resolveBrowserWorkspaceOwner } from '@/lib/browser/workspace/browser-workspace-source-resolution'
import { useAppStore } from '@/store/index'
import type { BrowserSplitFocusEligibility } from '../../../../../shared/browser/guest-lifecycle/browser-page-command-target'
import { toVisibleTabType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  hasHorizontalSplit,
  pruneLiveLayout,
  resolveHorizontalSplitFocusEligibility,
  resolveHorizontalTabGroupId,
  type ResolveHorizontalTabGroupInput,
  type TabGroupFocusDirection
} from './tab-group-focus-layout'

export {
  resolveHorizontalSplitFocusEligibility,
  resolveHorizontalTabGroupId,
  type ResolveHorizontalTabGroupInput,
  type TabGroupFocusDirection
}

const EDITOR_INPUT_SELECTOR =
  '.monaco-editor textarea.inputarea, textarea.inputarea, .ProseMirror[contenteditable="true"], [contenteditable="true"]'
let focusNavigationSeq = 0

export function computeBrowserSplitFocusEligibilityByWorkspace(
  state: Pick<
    ReturnType<typeof useAppStore.getState>,
    'layoutByWorktree' | 'groupsByWorktree' | 'activeGroupIdByWorktree' | 'unifiedTabsByWorktree'
  >
): Record<string, BrowserSplitFocusEligibility> {
  const result: Record<string, BrowserSplitFocusEligibility> = {}
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    const browserTabs = tabs.filter((tab) => tab.contentType === 'browser')
    if (browserTabs.length === 0) {
      continue
    }
    const groups = state.groupsByWorktree[worktreeId] ?? []
    const layout = getEffectiveLayoutForWorktree(
      worktreeId,
      state.layoutByWorktree,
      state.groupsByWorktree,
      state.activeGroupIdByWorktree
    )
    for (const tab of browserTabs) {
      result[tab.entityId] = resolveHorizontalSplitFocusEligibility({
        layout,
        groups,
        activeGroupId: tab.groupId
      })
    }
  }
  return result
}

function blurActiveElement(): void {
  if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur()
  }
}

function focusTabGroupSurface(worktreeId: string, groupId: string, navigationSeq: number): void {
  const state = useAppStore.getState()
  const group = (state.groupsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.id === groupId
  )
  const activeTab = group?.activeTabId
    ? (state.unifiedTabsByWorktree[worktreeId] ?? []).find((tab) => tab.id === group.activeTabId)
    : undefined

  if (!activeTab) {
    blurActiveElement()
    return
  }

  if (activeTab.contentType === 'terminal') {
    const targetTabId = activeTab.id
    const activeLeafId = state.terminalLayoutsByTabId[activeTab.entityId]?.activeLeafId ?? null
    // Release an active editor/input before deferred focus so Terminal Chat UI composer can claim focus.
    blurActiveElement()
    focusTerminalTabSurface(activeTab.entityId, activeLeafId, {
      shouldFocus: () => {
        if (navigationSeq !== focusNavigationSeq) {
          return false
        }
        const latest = useAppStore.getState()
        if (latest.activeGroupIdByWorktree[worktreeId] !== groupId) {
          return false
        }
        const latestGroup = (latest.groupsByWorktree[worktreeId] ?? []).find(
          (candidate) => candidate.id === groupId
        )
        return latestGroup?.activeTabId === targetTabId
      }
    })
    return
  }

  if (activeTab.contentType === 'agent-session' || activeTab.contentType === 'room') {
    // Release an active editor/input so native chat composer reveal focus does not preserve the previous split's editor.
    blurActiveElement()
    requestNativeChatComposerFocus(activeTab.id)
    return
  }

  if (activeTab.contentType === 'browser') {
    const workspace = (state.browserTabsByWorktree[worktreeId] ?? []).find(
      (tab) => tab.id === activeTab.entityId
    )
    const pageId = workspace?.activePageId ?? activeTab.entityId
    const page = workspace
      ? (state.browserPagesByWorkspace[workspace.id] ?? []).find(
          (candidate) => candidate.id === pageId
        )
      : undefined
    requestBrowserFocus({
      pageId,
      target: page && isBlankBrowserUrl(page.url) ? 'address-bar' : 'webview'
    })
    return
  }

  if (toVisibleTabType(activeTab.contentType) === 'editor') {
    const body =
      typeof document !== 'undefined' ? getTabGroupBodyElement(groupId, worktreeId) : null
    const editorInput = body?.querySelector<HTMLElement>(EDITOR_INPUT_SELECTOR)
    if (editorInput) {
      editorInput.focus()
      return
    }
  }

  blurActiveElement()
}

export function focusTabGroupInDirection(
  worktreeId: string | null,
  direction: TabGroupFocusDirection,
  options: { sourceBrowserPageId?: string; claimOnly?: boolean } = {}
): boolean {
  const state = useAppStore.getState()
  let resolvedWorktreeId = worktreeId
  let currentGroupId = resolvedWorktreeId
    ? state.activeGroupIdByWorktree[resolvedWorktreeId]
    : undefined

  if (options.sourceBrowserPageId) {
    const owner = resolveBrowserWorkspaceOwner(state, options.sourceBrowserPageId)
    if (owner) {
      const browserTab = (state.unifiedTabsByWorktree[owner.worktreeId] ?? []).find(
        (tab) => tab.contentType === 'browser' && tab.entityId === owner.workspaceId
      )
      if (browserTab) {
        resolvedWorktreeId = owner.worktreeId
        currentGroupId = browserTab.groupId
      }
    }
  }

  if (!resolvedWorktreeId) {
    return false
  }

  const groups = state.groupsByWorktree[resolvedWorktreeId] ?? []
  const liveGroupIds = new Set(groups.map((group) => group.id))
  if (liveGroupIds.size < 2) {
    return false
  }

  const layout = getEffectiveLayoutForWorktree(
    resolvedWorktreeId,
    state.layoutByWorktree,
    state.groupsByWorktree,
    state.activeGroupIdByWorktree
  )
  const pruned = pruneLiveLayout(layout, liveGroupIds)
  if (!hasHorizontalSplit(pruned)) {
    return false
  }
  if (options.claimOnly) {
    return true
  }

  const targetGroupId = resolveHorizontalTabGroupId({
    layout: pruned,
    groups,
    activeGroupId: currentGroupId,
    direction
  })
  if (!targetGroupId) {
    // Still claim the chord at the outer horizontal edge so Terminal/Chat/Editor do not receive stray input.
    if (options.sourceBrowserPageId) {
      requestBrowserFocus({ pageId: options.sourceBrowserPageId, target: 'webview' })
    }
    return true
  }

  const navigationSeq = ++focusNavigationSeq
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  state.focusGroup(resolvedWorktreeId, targetGroupId)
  focusTabGroupSurface(resolvedWorktreeId, targetGroupId, navigationSeq)
  return true
}

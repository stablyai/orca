import { FOCUS_TERMINAL_PANE_EVENT, type FocusTerminalPaneDetail } from '@/constants/terminal'
import { adjacentWorkspaceSplit } from './adjacent-workspace-split'
import { toVisibleTabType } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { GroupSide } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { requestBrowserFocus } from '@/components/browser-pane/host-guest/input/browser-focus'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { getTabGroupBodyElement } from '@/components/tab-group/drag/tab-group-panel-split-target'
import { isGroupFocusedInStore } from '@/components/tab-group/panel/is-group-focused-in-store'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import { activateCycledTabOnOwner } from '@/lib/workspace/tabs/cycled-tab-owner-activation'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'

export function focusWorkspaceSplit(worktreeId: string, side: GroupSide): void {
  const state = useAppStore.getState()
  const source = state.activeGroupIdByWorktree[worktreeId]
  if (!source) {
    return
  }
  const layout = state.layoutByWorktree[worktreeId] ?? { type: 'leaf', groupId: source }
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const activeTab = (groupId: string) => {
    const id = groups.find((group) => group.id === groupId)?.activeTabId
    return tabs.find((tab) => tab.groupId === groupId && tab.id === id)
  }
  const target = adjacentWorkspaceSplit(layout, source, side, (groupId) => {
    const tab = activeTab(groupId)
    return tab?.contentType === 'terminal' ? state.terminalLayoutsByTabId[tab.entityId] : undefined
  })
  if (!target) {
    return
  }
  const group = groups.find((candidate) => candidate.id === target.groupId)
  if (!group) {
    return
  }
  const tab = activeTab(group.id)
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  // Release the old input even when the destination has no keyboard target.
  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur()
  }
  if (source !== group.id) {
    appStoreActions.focusGroup(worktreeId, group.id)
  }
  if (!tab) {
    getTabGroupBodyElement(group.id, worktreeId)
      ?.querySelector<HTMLElement>('.split-pane-landing input')
      ?.focus()
    return
  }

  const type = toVisibleTabType(tab.contentType)
  if (source !== group.id) {
    appStoreActions.activateTab(tab.id, { worktreeId, preservePreview: true })
    if (type !== 'terminal' && tab.contentType !== 'room') {
      activateCycledTabOnOwner(worktreeId, { type, id: tab.entityId, tabId: tab.id })
    }
  }
  const stillFocused = () =>
    isGroupFocusedInStore(worktreeId, group.id) &&
    useAppStore.getState().groupsByWorktree[worktreeId]?.find((item) => item.id === group.id)
      ?.activeTabId === tab.id
  switch (type) {
    case 'terminal': {
      const leafId =
        target.leafId ?? state.terminalLayoutsByTabId[tab.entityId]?.activeLeafId ?? null
      activateTerminalTabOnOwner(worktreeId, tab.entityId, leafId)
      if (target.leafId) {
        window.dispatchEvent(
          new CustomEvent<FocusTerminalPaneDetail>(FOCUS_TERMINAL_PANE_EVENT, {
            detail: { tabId: tab.entityId, leafId: target.leafId }
          })
        )
        // A prompt card may already own focus inside the cover.
        if (document.activeElement?.matches('.native-chat-pane-shell')) {
          requestNativeChatComposerFocus(tab.id)
        }
      }
      focusTerminalTabSurface(tab.entityId, leafId, {
        onlyIfFocusUnclaimed: true,
        shouldFocus: stillFocused
      })
      break
    }
    case 'simulator':
      // The simulator has no keyboard target beyond tab activation.
      return
    case 'agent-session':
      requestNativeChatComposerFocus(tab.id)
      break
    case 'browser': {
      const pageId = state.browserTabsByWorktree[worktreeId]?.find(
        (item) => item.id === tab.entityId
      )?.activePageId
      if (pageId) {
        requestBrowserFocus({ pageId, target: 'webview', stillWanted: stillFocused })
      }
      break
    }
    case 'editor':
      appStoreActions.requestEditorFocus(tab.entityId, worktreeId, tab.id)
      break
  }
}

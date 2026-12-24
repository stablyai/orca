import { useLayoutEffect, useMemo, useRef } from 'react'
import { clearClientHostedBrowserRowSelection } from '@/runtime/browser/client-hosting/client-hosted-browser-row-state'
import { noteUserWorkspaceSwitch } from '@/lib/workspace/activation/workspace-switch-user-act'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { useAppStore } from '@/store/index'
import type { TabBarItem } from './tab-bar-item-model'
import type { TabBarProps } from '../tab-bar-props'
import { withLayoutOwnerTabProps } from './tab-bar-layout-owner-props'
import type { TabPinOptions } from '@/store/slices/tabs/tabs-slice-contract'

type TabBarItemActionSource = {
  orderedItems: readonly TabBarItem[]
  pinnedHomeId: string | null
  props: Pick<
    TabBarProps,
    | 'worktreeId'
    | 'onActivate'
    | 'onActivateFile'
    | 'onActivateBrowserTab'
    | 'onActivateAgentSession'
    | 'onClose'
    | 'onCloseFile'
    | 'onCloseBrowserTab'
    | 'onCloseOthers'
    | 'onCloseToRight'
    | 'onCloseToLeft'
    | 'onCloseSplitPane'
    | 'onCloseAllFiles'
    | 'onSetCustomTitle'
    | 'onSetTabColor'
    | 'onTogglePaneExpand'
    | 'onDuplicateBrowserTab'
    | 'onMakePreviewFilePermanent'
  >
  togglePinned: (item: TabBarItem, opts?: TabPinOptions) => void
  toggleTabViewMode: (tabId: string) => void
}

export type TabBarItemActions = {
  pinEdge: (
    tabCount: number,
    pinned: boolean,
    home: boolean
  ) => { visibleTabId: string; unifiedTabId: string; side: 'left' | 'right' }
  activateTerminal: (tabId: string) => void
  activateFile: (fileId: string) => void
  activateBrowserTab: (tabId: string) => void
  activateAgentSession: (tabId: string) => void
  /** Any item, by the activation its kind's row uses. */
  activateItem: (item: TabBarItem) => void
  close: (tabId: string) => void
  closeFile: (fileId: string) => void
  closeBrowserTab: (tabId: string) => void
  closeOthers: (tabId: string) => void
  closeToRight: (tabId: string) => void
  closeToLeft: (tabId: string) => void
  closeSplitPane: () => void
  closeAllFiles: () => void
  setCustomTitle: (tabId: string, title: string | null) => void
  setTabColor: (tabId: string, color: string | null) => void
  togglePaneExpand: (tabId: string) => void
  duplicateBrowserTab: (tabId: string, unifiedTabId: string) => void
  makePreviewFilePermanent: (fileId: string, tabId?: string) => void
  togglePinned: (item: TabBarItem, opts?: TabPinOptions) => void
  toggleViewMode: (tabId: string) => void
}

/** Actions that read the strip's handlers when called, so their own identity never has to change. */
export function useTabBarItemActions(source: TabBarItemActionSource): TabBarItemActions {
  const latest = useRef(source)
  // Why an effect: a render React abandons must not hand its handlers to the tabs already on screen.
  useLayoutEffect(() => {
    latest.current = source
  })
  return useMemo(() => {
    // Clear client-hosted selection for every real-tab activation, including re-clicks that leave activeTabId unchanged.
    function activateRealTab(activate: () => void): void {
      cancelPendingBotThreadOpen()
      cancelPendingChatOpen()
      clearClientHostedBrowserRowSelection()
      // Picking a tab is the user acting on its workspace: its restore may start a stopped distro.
      noteUserWorkspaceSwitch(useAppStore.getState().activeWorktreeId)
      activate()
    }
    const actions: TabBarItemActions = {
      // Read the committed strip only on a crossing drag. Moving a pin must not invalidate every row.
      pinEdge: (tabCount, pinned, home) => {
        const { orderedItems, pinnedHomeId } = latest.current
        const homeCount = pinnedHomeId === null ? 0 : 1
        // The close count includes the hovered tab itself, even when pinned.
        const unpinnedCount = tabCount - Number(pinned)
        const end =
          orderedItems.length - unpinnedCount + (homeCount && !orderedItems[0]?.isPinned ? 1 : 0)
        const after = home || pinned ? end === orderedItems.length : end > homeCount
        const edge = orderedItems[after ? end - 1 : end]!
        return {
          visibleTabId: edge.id,
          unifiedTabId: edge.unifiedTabId,
          side: after ? 'right' : 'left'
        }
      },
      activateTerminal: (tabId) => activateRealTab(() => latest.current.props.onActivate(tabId)),
      activateFile: (fileId) =>
        activateRealTab(() => latest.current.props.onActivateFile?.(fileId)),
      activateBrowserTab: (tabId) =>
        activateRealTab(() => latest.current.props.onActivateBrowserTab?.(tabId)),
      activateAgentSession: (tabId) =>
        activateRealTab(() => latest.current.props.onActivateAgentSession?.(tabId)),
      activateItem: (item) => {
        switch (item.type) {
          case 'terminal':
            actions.activateTerminal(item.id)
            return
          case 'agent-session':
          case 'room':
            actions.activateAgentSession(item.id)
            return
          case 'browser':
            actions.activateBrowserTab(item.id)
            return
          case 'editor':
          case 'simulator':
            actions.activateFile(item.id)
        }
      },
      close: (tabId) => latest.current.props.onClose(tabId),
      closeFile: (fileId) => latest.current.props.onCloseFile?.(fileId),
      closeBrowserTab: (tabId) => latest.current.props.onCloseBrowserTab?.(tabId),
      closeOthers: (tabId) => latest.current.props.onCloseOthers(tabId),
      closeToRight: (tabId) => latest.current.props.onCloseToRight(tabId),
      closeToLeft: (tabId) => latest.current.props.onCloseToLeft(tabId),
      closeSplitPane: () => latest.current.props.onCloseSplitPane?.(),
      closeAllFiles: () => latest.current.props.onCloseAllFiles?.(),
      setCustomTitle: (tabId, title) => latest.current.props.onSetCustomTitle(tabId, title),
      setTabColor: (tabId, color) => latest.current.props.onSetTabColor(tabId, color),
      togglePaneExpand: (tabId) => latest.current.props.onTogglePaneExpand(tabId),
      duplicateBrowserTab: (tabId, unifiedTabId) =>
        latest.current.props.onDuplicateBrowserTab?.(tabId, unifiedTabId),
      makePreviewFilePermanent: (fileId, tabId) =>
        latest.current.props.onMakePreviewFilePermanent?.(fileId, tabId),
      togglePinned: (item, opts) => latest.current.togglePinned(item, opts),
      toggleViewMode: (tabId) => latest.current.toggleTabViewMode(tabId)
    }
    return {
      ...actions,
      ...withLayoutOwnerTabProps(actions, () => latest.current.props.worktreeId)
    }
  }, [])
}

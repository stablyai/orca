import { useCallback } from 'react'
import {
  isBotPageChatHidden,
  resolveBotPagePaneVisibility,
  type BotPagePaneVisibility
} from '#shared/bots/layout/bot-page-layout'
import {
  isPersonWorkspaceKey,
  physicalWorkspaceOf
} from '#shared/workspace/identity/person-workspace-key'
import { selectAppRailWidth } from '@/components/app-rail/app-rail-layout'
import { getRenderedSidebarWidthCssValue } from '@/hooks/useSidebarResize'
import { useBotForWorkspace, useBotGroupForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useSharedBotPendingBot } from '@/lib/shared-bot-pending-open'
import { isTabWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { appStoreActions } from '@/store/actions'
import {
  useAppStoreFieldsWhen,
  useAppStoreKey,
  useAppStoreKeyWhen
} from '@/store/use-app-store-keys'

const APP_RAIL_WIDTH_KEYS = ['settings', 'appRailIntroStage', 'appRailPreview'] as const

/**
 * Boolean selector for AppChromeLayout: stays false and unsubscribed from bot catalogs on every
 * non-maximized workspace so regular workspace switches never re-render App.
 */
export function useBotPageSidePaneMaximized(params: {
  workspaceChromeActive: boolean
  rightSidebarOpen: boolean
  showRightSidebarControls: boolean
}): boolean {
  const canEvaluate =
    params.workspaceChromeActive &&
    params.showRightSidebarControls &&
    params.rightSidebarOpen &&
    !isTabWindow()
  const hiddenWorkspaceKey = useAppStoreFieldsWhen(
    canEvaluate,
    ['activeWorktreeId', 'botPageLayout'],
    (s) => {
      if (!s.activeWorktreeId || isPersonWorkspaceKey(s.activeWorktreeId)) {
        return null
      }
      const physicalKey = physicalWorkspaceOf(s.activeWorktreeId)
      return isBotPageChatHidden(s.botPageLayout, physicalKey) ? physicalKey : null
    },
    null
  )
  const hostId = useAppStoreKeyWhen(
    hiddenWorkspaceKey !== null,
    'activeWorkspaceExecutionHostId',
    (id) => id ?? undefined,
    undefined
  )
  const bot = useBotForWorkspace(hiddenWorkspaceKey, hostId)
  const group = useBotGroupForWorkspace(hiddenWorkspaceKey)
  const pendingBot = useSharedBotPendingBot()
  return resolveBotPagePaneVisibility({
    isBotPage: bot !== null || group !== null,
    hasOpenSidePane: canEvaluate && pendingBot === null,
    chatPaneHiddenPreference: hiddenWorkspaceKey !== null
  }).isSidePaneMaximized
}

type RightSidebarBotPageLayout = {
  visibility: BotPagePaneVisibility
  toggleChatPane: () => void
  setPanelWidth: (width: number) => void
  savedPanelWidth: number | null
  needsCollapsedLeftHeaderSpacer: boolean
  flushLeftEdge: boolean
  applyRenderedSize: (container: HTMLDivElement, nextWidth: number) => void
  containerClassName: string
  showResizeHandle: boolean
}

/** RightSidebar layout state and actions for a bot page's split/maximized panel mode. */
export function useRightSidebarBotPageLayout(params: {
  showsHomeTab: boolean
  activeFolderWorkspaceKey: string | null
  rightSidebarOpen: boolean
  hasVisiblePanel: boolean
  activeTabIsPlugin: boolean
  activityBarSideWidth: number
}): RightSidebarBotPageLayout {
  const activeWorktreeIsPerson = useAppStoreKey('activeWorktreeId', (id) =>
    id ? isPersonWorkspaceKey(id) : false
  )
  const workspaceKey =
    params.showsHomeTab && !activeWorktreeIsPerson && !isTabWindow()
      ? params.activeFolderWorkspaceKey
      : null
  const isOwnBotPage = workspaceKey !== null
  const chatPaneHiddenPreference = useAppStoreKeyWhen(
    isOwnBotPage,
    'botPageLayout',
    (layout) => isBotPageChatHidden(layout, workspaceKey),
    false
  )
  const savedPanelWidth = useAppStoreKeyWhen(
    isOwnBotPage,
    'botPageLayout',
    (layout) => layout.panelWidth,
    null
  )
  const visibility = resolveBotPagePaneVisibility({
    isBotPage: isOwnBotPage,
    hasOpenSidePane: params.hasVisiblePanel,
    chatPaneHiddenPreference,
    activeSideTabIsPlugin: params.activeTabIsPlugin
  })
  const sidebarOpen = useAppStoreKeyWhen(
    visibility.isSidePaneMaximized,
    'sidebarOpen',
    (open) => open,
    true
  )
  const appRailWidth = useAppStoreFieldsWhen(
    visibility.isSidePaneMaximized,
    APP_RAIL_WIDTH_KEYS,
    selectAppRailWidth,
    0
  )
  const toggleChatPane = useCallback(() => {
    if (workspaceKey) {
      appStoreActions.toggleBotPageChatHidden(workspaceKey)
    }
  }, [workspaceKey])
  const setPanelWidth = useCallback(
    (width: number) => {
      if (isOwnBotPage) {
        appStoreActions.setBotPagePanelWidth(width)
      } else {
        appStoreActions.setRightSidebarWidth(width)
      }
    },
    [isOwnBotPage]
  )
  const applyRenderedSize = useCallback(
    (container: HTMLDivElement, nextWidth: number) => {
      container.style.width = visibility.isSidePaneMaximized
        ? ''
        : getRenderedSidebarWidthCssValue(
            params.rightSidebarOpen,
            nextWidth,
            params.activityBarSideWidth
          )
    },
    [visibility.isSidePaneMaximized, params.rightSidebarOpen, params.activityBarSideWidth]
  )
  const containerClassName = visibility.isSidePaneMaximized
    ? 'relative flex-1 min-w-0 flex flex-row overflow-hidden'
    : params.rightSidebarOpen
      ? 'relative flex-shrink-0 flex flex-row overflow-visible'
      : 'relative flex-shrink-0 flex flex-row overflow-hidden'
  return {
    visibility,
    toggleChatPane,
    setPanelWidth,
    savedPanelWidth,
    needsCollapsedLeftHeaderSpacer: visibility.isSidePaneMaximized && !sidebarOpen,
    flushLeftEdge: visibility.isSidePaneMaximized && !sidebarOpen && appRailWidth === 0,
    applyRenderedSize,
    containerClassName,
    showResizeHandle: params.rightSidebarOpen && !visibility.isSidePaneMaximized
  }
}

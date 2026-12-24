import { useCallback, useEffect, useMemo, useRef } from 'react'
import { View } from 'react-native'
import { stylesSheet } from './mobile-session-styles'
import { useThemedStyles } from '../theme/themed-styles'
import type { MobileSessionController } from './use-mobile-session-controller'
import {
  MobileSessionContentRow,
  type MobileSessionContentRowController
} from './MobileSessionContentRow'
import { MobileSessionHeader, type MobileSessionHeaderController } from './MobileSessionHeader'
import { MobileSessionSheets, type MobileSessionSheetsController } from './MobileSessionSheets'
import {
  MobileWorkerAutoCloseStrip,
  type MobileWorkerAutoCloseStripController
} from './tabs/MobileWorkerAutoCloseStrip'
import {
  BotChatOpenContext,
  BotItemNumberOpenContext,
  BotItemOpenContext,
  BotPanelOpenContext
} from '../bots/items/bot-item-open'
import { openBotChatTab, type BotChatTabScope } from './bot-chat-tab-open'
import { useResponsiveLayout } from '../layout/responsive-layout'
import {
  MobileSessionSidebar,
  type MobileSessionSidebarController
} from './tabs/MobileSessionSidebar'
import { MobileSessionSidebarStage } from './tabs/MobileSessionSidebarStage'
import { useMobileSessionSidebar } from './tabs/use-mobile-session-sidebar'
import { SidebarPageDragContext } from './tabs/sidebar-page-drag'
import {
  MobileSessionTabSummariesContext,
  useMobileSessionTabSummaryChannel
} from './tabs/use-mobile-session-tab-summaries'
import { SESSION_PANE_INTENT_PARAM } from './session-pane-intent'
import { useSessionRouteRequest } from './use-session-route-request'
import { SessionListLongPressOverride } from '../navigation/session-list-long-press-context'

type MobileSessionSurfaceController = Pick<
  MobileSessionController,
  | 'setMobileSessionRootRef'
  | 'itemsOnPhone'
  | 'openBotPanel'
  | 'routeBot'
  | 'openItemNumber'
  | 'sessionTabs'
  | 'activeSessionTabId'
  | 'switchSessionTab'
  | 'openNativeSession'
  | 'worktreeId'
  | 'presentedConnState'
  | 'connectionEscalated'
  | 'showConnectionRetry'
  | 'activeSessionTab'
  | 'worktreeName'
  | 'terminalSummary'
> &
  MobileSessionSidebarController &
  MobileSessionHeaderController &
  MobileWorkerAutoCloseStripController &
  MobileSessionContentRowController &
  MobileSessionSheetsController

export function MobileSessionSurface({
  controller
}: {
  controller: MobileSessionSurfaceController
}) {
  const styles = useThemedStyles(stylesSheet)
  const { setMobileSessionRootRef } = controller
  const layout = useResponsiveLayout()
  const { itemsOnPhone, openBotPanel, routeBot, openItemNumber } = controller
  const latestChatTabScope: BotChatTabScope = {
    client: controller.client,
    routeBot,
    sessionTabs: controller.sessionTabs,
    activeSessionTabId: controller.activeSessionTabId,
    switchSessionTab: controller.switchSessionTab,
    openNativeSession: controller.openNativeSession,
    worktreeId: controller.worktreeId
  }
  const chatTabScopeRef = useRef(latestChatTabScope)
  useEffect(() => {
    chatTabScopeRef.current = latestChatTabScope
  })
  const openChat = useCallback((chat: { chatId: string; home?: true }) => {
    openBotChatTab({ chatId: chat.chatId, home: chat.home === true }, chatTabScopeRef.current)
  }, [])
  // From the wide layout up the sidebar docks as a column; a phone, sideways too, slides the session aside.
  const sidebar = useMobileSessionSidebar(layout.isWideLayout)
  const summaries = useMobileSessionTabSummaryChannel()
  // A notification naming a tab here lands on that tab, not behind the sidebar.
  const paneRequest = useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM)
  const { open: sidebarOpen, docked: sidebarDocked, close: closeSidebar } = sidebar
  useEffect(() => {
    if (paneRequest?.value && sidebarOpen && !sidebarDocked) {
      closeSidebar()
    }
  }, [paneRequest])
  const connectionIssue =
    controller.presentedConnState !== 'connected' ||
    controller.connectionEscalated ||
    controller.showConnectionRetry
  const openItem = useMemo(
    () =>
      itemsOnPhone ? (itemUid: string) => openBotPanel({ item: itemUid, fromChat: true }) : null,
    [itemsOnPhone, openBotPanel]
  )
  const routeBotId = routeBot?.bot.id
  // Keyed on the ids, so an Activity read that changes none doesn't redraw every card using the opener.
  const automationIds = (routeBot?.activity?.automations ?? [])
    .map((row) => row.automation.id)
    .join('\n')
  const panelOpener = useMemo(
    () =>
      itemsOnPhone && routeBotId
        ? {
            botId: routeBotId,
            open: openBotPanel,
            automationIds: new Set(automationIds.split('\n'))
          }
        : null,
    [itemsOnPhone, routeBotId, openBotPanel, automationIds]
  )
  const { requestLeaveToSessionList, setShowQuickCommands, setShowCustomKeyModal } = controller
  // Dismiss the originating drawer first so the draft prompt can present over it.
  const leaveToSessionList = useCallback(() => {
    setShowQuickCommands(false)
    setShowCustomKeyModal(false)
    return requestLeaveToSessionList()
  }, [requestLeaveToSessionList, setShowQuickCommands, setShowCustomKeyModal])
  return (
    <SessionListLongPressOverride action={leaveToSessionList}>
      <View ref={setMobileSessionRootRef} style={styles.container}>
        <MobileSessionSidebarStage
          sidebar={sidebar}
          cardLabel={controller.activeSessionTab?.title || controller.worktreeName}
          panel={
            <MobileSessionSidebar
              controller={controller}
              sidebar={sidebar}
              summaries={summaries}
              place={controller.terminalSummary}
              connectionIssue={connectionIssue}
            />
          }
        >
          <View style={styles.kavInner}>
            <MobileSessionHeader
              controller={controller}
              summaries={summaries}
              sidebar={sidebar}
              connectionIssue={connectionIssue}
            />
            <MobileWorkerAutoCloseStrip controller={controller} />
            {/* A chat's item chips and `item:<n>` links open the item's page in the bot panel. */}
            <BotItemOpenContext.Provider value={openItem}>
              <BotItemNumberOpenContext.Provider value={openItemNumber}>
                <BotChatOpenContext.Provider value={openChat}>
                  <BotPanelOpenContext.Provider value={panelOpener}>
                    <SidebarPageDragContext.Provider value={sidebar.pageDrag}>
                      {/* Split pane headings read their agent marks from the bar's summaries. */}
                      <MobileSessionTabSummariesContext.Provider value={summaries}>
                        <MobileSessionContentRow
                          controller={controller}
                          connectionIssue={connectionIssue}
                        />
                      </MobileSessionTabSummariesContext.Provider>
                    </SidebarPageDragContext.Provider>
                  </BotPanelOpenContext.Provider>
                </BotChatOpenContext.Provider>
              </BotItemNumberOpenContext.Provider>
            </BotItemOpenContext.Provider>
          </View>
        </MobileSessionSidebarStage>
        <MobileSessionSheets controller={controller} />
      </View>
    </SessionListLongPressOverride>
  )
}

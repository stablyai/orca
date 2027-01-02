import type { MobileSessionGroups } from './mobile-session-groups'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { View, type HostInstance } from 'react-native'
import { stylesSheet } from './mobile-session-styles'
import { useThemedStyles } from '../theme/themed-styles'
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
import { useMobilePausedBot } from './native-chat/use-mobile-paused-bot'
import { openBotChatTab, type BotChatTabScope } from './bot-chat-tab-open'
import { KeyboardYieldingHeader } from '../components/nav-bar/KeyboardYieldingHeader'
import { useNavRail } from '../layout/nav-rail'
import { useResponsiveLayout } from '../layout/responsive-layout'
import { useIsBesideHome, useOpensBeside } from '../navigation/open-beside'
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
import { useTerminalRailGround } from '../terminal/session/accessory-keys/terminal-rail-ground'
import { TerminalRailScheme } from '../terminal/session/accessory-keys/TerminalRailScheme'
import { SessionStepStage } from './motion/SessionStepStage'
import { useSessionPageMotion } from './motion/use-session-page-motion'
import { SessionThreads, type SessionThreadsController } from './threads/SessionThreads'
import { SESSION_PANE_INTENT_PARAM } from './session-pane-intent'
import { useSessionRouteRequest } from './use-session-route-request'

type MobileSessionSurfaceController = Pick<
  MobileSessionGroups,
  | 'route'
  | 'workspace'
  | 'tabState'
  | 'selection'
  | 'tabSwitching'
  | 'accessorySelection'
  | 'presentation'
  | 'bot'
  | 'nativeSessions'
> &
  SessionThreadsController &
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
  const { setMobileSessionRootRef } = controller.accessorySelection
  const layout = useResponsiveLayout()
  const inRail = useNavRail()
  // Enter is last in the strip there.
  const keysInRail = useTerminalRailGround(controller) !== null
  const { itemsOnPhone, openBotPanel, routeBot, openItemNumber } = controller.bot
  const { rememberChat } = controller.fileActions.chatReturn
  const latestChatTabScope: BotChatTabScope = {
    client: controller.connection.client,
    routeBot,
    sessionTabs: controller.tabState.sessionTabs,
    activeSessionTabId: controller.tabState.activeSessionTabId,
    switchSessionTab: controller.tabSwitching.switchSessionTab,
    openNativeSession: controller.nativeSessions.openNativeSession,
    worktreeId: controller.route.worktreeId
  }
  const chatTabScopeRef = useRef(latestChatTabScope)
  useEffect(() => {
    chatTabScopeRef.current = latestChatTabScope
  })
  const openChat = useCallback(
    (chat: { chatId: string; home?: true }) => {
      openBotChatTab(
        { chatId: chat.chatId, home: chat.home === true },
        chatTabScopeRef.current,
        (opened) => rememberChat(opened)
      )
    },
    [rememberChat]
  )
  // From the wide layout up the sidebar docks as a column; a phone, sideways too, slides the session aside.
  const sidebar = useMobileSessionSidebar(layout.isWideLayout)
  const summaries = useMobileSessionTabSummaryChannel()
  const motion = useSessionPageMotion()
  const columnRef = useRef<HostInstance>(null)
  // A notification naming a tab here lands on that tab, not behind the sidebar.
  const paneRequest = useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM)
  const { open: sidebarOpen, docked: sidebarDocked, close: closeSidebar } = sidebar
  useEffect(() => {
    if (paneRequest?.value && sidebarOpen && !sidebarDocked) {
      closeSidebar()
    }
  }, [paneRequest])
  const pausedBot = useMobilePausedBot(controller)
  const connectionIssue =
    controller.presentation.presentedConnState !== 'connected' ||
    controller.presentation.connectionEscalated ||
    controller.presentation.showConnectionRetry
  // The header beside a docked sidebar names the outage already.
  const besideOutage = connectionIssue && sidebarDocked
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
  // With Home's list folded away a lone chat stays as wide as reads well, in the middle.
  const besideHome = useIsBesideHome()
  const opensBeside = useOpensBeside()
  const alone = !sidebarOpen && controller.screenLayout.activePanel === null
  const margin =
    besideHome && alone && controller.nativeChat.showNativeChat
      ? Math.max(0, (layout.width - layout.contentMaxWidth) / 2)
      : 0
  return (
    <View ref={setMobileSessionRootRef} style={styles.container}>
      <MobileSessionSidebarStage
        sidebar={sidebar}
        cardLabel={
          controller.selection.activeSessionTab?.title || controller.workspace.worktreeName
        }
        panel={
          <MobileSessionSidebar
            controller={controller}
            sidebar={sidebar}
            summaries={summaries}
            place={
              besideOutage
                ? (controller.presentation.place ?? '')
                : controller.presentation.terminalSummary
            }
            connectionIssue={connectionIssue && !besideOutage}
          />
        }
      >
        <SessionStepStage
          tabId={controller.tabState.activeSessionTabId}
          step={controller.fileActions.chatReturn.stepRef}
        >
          <KeyboardYieldingHeader
            column={columnRef}
            keeps={controller.screenLayout.insets.top}
            margin={margin}
          >
            <TerminalRailScheme controller={controller}>
              <MobileSessionHeader
                controller={controller}
                summaries={summaries}
                sidebar={sidebar}
                motion={motion}
                connectionIssue={connectionIssue}
                paused={pausedBot !== null}
              />
            </TerminalRailScheme>
          </KeyboardYieldingHeader>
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
                        columnRef={columnRef}
                        margin={margin}
                        motion={motion}
                        connectionIssue={connectionIssue}
                        pausedBot={pausedBot}
                      />
                    </MobileSessionTabSummariesContext.Provider>
                  </SidebarPageDragContext.Provider>
                </BotPanelOpenContext.Provider>
              </BotChatOpenContext.Provider>
            </BotItemNumberOpenContext.Provider>
          </BotItemOpenContext.Provider>
        </SessionStepStage>
      </MobileSessionSidebarStage>
      {/* On an opened iPhone Duo Home's list and tabs are right here. */}
      {inRail && !keysInRail && !opensBeside ? (
        <SessionThreads controller={controller} covered={sidebar.open && !sidebar.docked} />
      ) : null}
      <MobileSessionSheets
        controller={controller}
        onShowNote={() => {
          if (!sidebarDocked) {
            closeSidebar()
          }
        }}
      />
    </View>
  )
}

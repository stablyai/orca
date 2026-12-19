import { useCallback, useEffect, useMemo, type ComponentProps } from 'react'
import { View } from 'react-native'
import { stylesSheet } from './mobile-session-styles'
import { useThemedStyles } from '../theme/themed-styles'
import type { MobileSessionController } from './use-mobile-session-controller'
import { MobileSessionContentRow } from './MobileSessionContentRow'
import { MobileSessionHeader } from './MobileSessionHeader'
import { MobileSessionSheets } from './MobileSessionSheets'
import { MobileWorkerAutoCloseStrip } from './tabs/MobileWorkerAutoCloseStrip'
import {
  BotChatOpenContext,
  BotItemNumberOpenContext,
  BotItemOpenContext,
  BotPanelOpenContext
} from '../bots/bot-item-open'
import { openBotChatTab } from './bot-chat-tab-open'
import { useResponsiveLayout } from '../layout/responsive-layout'
import { MobileSessionSidebar } from './tabs/MobileSessionSidebar'
import { MobileSessionSidebarStage } from './tabs/MobileSessionSidebarStage'
import { useMobileSessionSidebar } from './tabs/use-mobile-session-sidebar'
import { SidebarPageDragContext } from './tabs/sidebar-page-drag'
import {
  MobileSessionTabSummariesContext,
  useMobileSessionTabSummaryChannel
} from './tabs/use-mobile-session-tab-summaries'
import { SESSION_PANE_INTENT_PARAM } from './session-pane-intent'
import { useSessionRouteRequest } from './use-session-route-request'

import { useReleasedSideInset } from '../layout/released-side-inset'
import { sideStripPadding } from './session-side-strip-inset'
import { DuoRailBackButton } from './DuoRailBackButton'
import { DuoRailJumpHost, DuoRailJumpOverlay } from './duo-rail-jump-controls'
import { useKeyboardOcclusion } from '../platform/keyboard/keyboard-occlusion'
import { useSessionRailBack } from './use-duo-rail-back'

// Read the keyboard here, so a keyboard change re-renders only these shells and not the whole session.
function KeyboardDuoRailJumpHost(
  props: Omit<ComponentProps<typeof DuoRailJumpHost>, 'keyboardInset'>
) {
  return <DuoRailJumpHost {...props} keyboardInset={useKeyboardOcclusion()} />
}

function KeyboardDuoRailBackButton(
  props: Omit<ComponentProps<typeof DuoRailBackButton>, 'keyboardInset'>
) {
  return <DuoRailBackButton {...props} keyboardInset={useKeyboardOcclusion()} />
}

export function MobileSessionSurface({ controller }: { controller: MobileSessionController }) {
  const styles = useThemedStyles(stylesSheet)
  const { setMobileSessionRootRef } = controller
  const layout = useResponsiveLayout()
  const releasedStrip = useReleasedSideInset()
  const { itemsOnPhone, openBotPanel, openNativeSession, worktreeId, sessionTabs } = controller
  const { switchSessionTab, activeSessionTabId, routeBot, openItemNumber } = controller
  const homeChatId = routeBot?.bot.chatSessionId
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
    () => (itemsOnPhone ? (itemUid: string) => openBotPanel({ item: itemUid }) : null),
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
  const openChat = useCallback(
    (chat: { chatId: string; home?: true }) =>
      openBotChatTab(
        { chatId: chat.chatId, home: chat.home === true },
        {
          homeChatId,
          sessionTabs,
          activeSessionTabId,
          switchSessionTab,
          openNativeSession,
          worktreeId
        }
      ),
    [homeChatId, sessionTabs, activeSessionTabId, switchSessionTab, openNativeSession, worktreeId]
  )
  const onRailBack = useSessionRailBack(() => {
    if (sidebarOpen && !sidebarDocked) {
      closeSidebar()
    } else {
      controller.requestLeaveSession()
    }
  })
  return (
    <KeyboardDuoRailJumpHost chatVisible={controller.showNativeChat}>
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
            <View style={sideStripPadding(releasedStrip)}>
              <MobileWorkerAutoCloseStrip controller={controller} />
            </View>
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
        <KeyboardDuoRailBackButton chatVisible={controller.showNativeChat} onBack={onRailBack} />
        <DuoRailJumpOverlay />
        <MobileSessionSheets controller={controller} />
      </View>
    </KeyboardDuoRailJumpHost>
  )
}

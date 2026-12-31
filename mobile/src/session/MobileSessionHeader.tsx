import type { MobileSessionGroups } from './mobile-session-groups'
import { useContext, useRef, useState, useSyncExternalStore } from 'react'
import { StyleSheet, View, type HostInstance } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { GestureDetector } from 'react-native-gesture-handler'
import {
  ChevronLeft,
  GitBranch,
  MessageSquare,
  MoreHorizontal,
  PanelLeftOpen,
  SquareTerminal
} from 'lucide-react-native'
import { MobileBotAvatar } from '../bots/avatars/MobileBotAvatar'
import { ItemsIcon, ItemsNeedYouIcon } from '../components/icons/ItemsIcons'
import { NavBar, NavBarRefreshLine } from '../components/nav-bar/NavBar'
import { CountBadge } from '../components/feedback/CountBadge'
import { useRefreshHint } from '../query/refresh-hint'
import { asNavBarButton, NavBarButton } from '../components/nav-bar/NavBarButton'
import { useRedial } from '../components/host-connection/use-redial'
import { mobileSessionStatusLabel } from '../transport/connection/mobile-session-connection-copy'
import {
  MobileSessionHeaderMoreMenu,
  type MobileSessionHeaderMoreMenuController
} from './MobileSessionHeaderMoreMenu'
import { mobileSessionHeaderMenuScopeKey } from './mobile-header-menu-target'
import { mobileAgentViewSwitch } from './native-chat/conversation/mobile-native-chat-toggle-action'
import { MobileSessionTitleBlock, sessionTitleTabMark } from './MobileSessionTitleBlock'
import { MobileSessionTabMark } from './tabs/MobileSessionTabMark'
import { MobileSessionTabsButton } from './tabs/MobileSessionTabsButton'
import { isForkedChatTab, type MobileSessionTabSummary } from './tabs/mobile-session-tab-rows'
import { storedSessionTabForPane } from './tabs/notification-pane-tab'
import { SESSION_PANE_INTENT_PARAM } from './session-pane-intent'
import { useSessionRouteRequest } from './use-session-route-request'
import { SessionOpeningPaneContext } from './use-session-opens-on-chat'
import { useMobileWorkerLabelPlace } from './tabs/mobile-worker-auto-close'
import { useMobileSessionTabSwipe } from './tabs/use-mobile-session-tab-swipe'
import { usePrimedNeighbourChats } from './tabs/use-primed-neighbour-chats'
import {
  useMobileSessionTabSummaries,
  usePublishTabSummaries,
  type MobileSessionTabSummaryChannel,
  type MobileSessionTabSummariesController
} from './tabs/use-mobile-session-tab-summaries'
import { useNow } from '../hooks/use-now'
import type { MobileSessionSidebar } from './tabs/use-mobile-session-sidebar'
import { isPendingTabListed } from './tabs/pending-new-tab'
import type { SessionPageMotion } from './motion/use-session-page-motion'
import { mobileForkAccessibleName } from './fork/mobile-fork-marked-name'
import { stylesSheet } from './mobile-session-styles'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useNavRail } from '../layout/nav-rail'
import { prStateIcon } from '../source-control/review/status/pr-state-token'
import { sessionTabPaneKey } from '#shared/remote-runtime/session-graph/session-tab-pane-key'
import { useCachedHostWorktrees } from './tabs/use-cached-host-worktrees'
import { SessionThreadsButton } from './threads/SessionThreadsButton'
import { useHostSidebarReveal } from '../layout/host-sidebar-reveal'
import { RouteBesideHostListContext } from '../navigation/route-shown'
import { useNavRail } from '../layout/nav-rail'
import { useTopChromeSpace } from '../layout/use-top-chrome-space'
import { useKeyboardPersistingTaps } from '../platform/keyboard/keyboard-persisting-taps'

export type MobileSessionHeaderController = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'workspace'
  | 'screenLayout'
  | 'tabState'
  | 'terminalState'
  | 'sheets'
  | 'selection'
  | 'nativeChat'
  | 'subscriptions'
  | 'fileActions'
  | 'tabSwitching'
  | 'terminalSend'
  | 'bulkClose'
  | 'presentation'
  | 'panelRoutes'
  | 'bot'
> &
  MobileSessionTabSummariesController &
  MobileSessionHeaderMoreMenuController

const AgentViewButton = asNavBarButton(function AgentViewButton({
  controller,
  press
}: {
  controller: MobileSessionHeaderController
  press: (action: () => void) => () => void
}) {
  const t = useMobileTranslation()
  const { activeSessionTab } = controller.selection
  const { activeSessionTabId, activeHandle } = controller.tabState
  const { nativeChatController, nativeChatTranscriptIsLocalReadable } = controller.nativeChat
  const { sessionViewReady, showNativeChat, setTabView } = nativeChatController
  if (
    !sessionViewReady ||
    activeSessionTab?.type !== 'terminal' ||
    activeSessionTab.id !== activeSessionTabId
  ) {
    return null
  }
  const view = {
    terminalHandle: activeHandle,
    isChat: showNativeChat,
    nativeChatTranscriptIsLocalReadable,
    t
  }
  const action = mobileAgentViewSwitch({ ...view, tab: activeSessionTab })
  if (!action) {
    return null
  }
  const switchView = () => {
    controller.terminalWebview.stopTerminalScroll()
    controller.terminalSend.dismissSoftwareKeyboard()
    setTabView(activeSessionTabId, showNativeChat ? 'terminal' : 'chat')
  }
  return (
    <NavBarButton
      accessibilityLabel={action.label}
      icon={SquareTerminal}
      swap={{ icon: MessageSquare, shown: !showNativeChat }}
      onPress={press(switchView)}
    />
  )
})

/** The workspace's changes, one tap away in a side strip; marked as the sidebar marks them. */
const SourceControlButton = asNavBarButton(function SourceControlButton({
  hostId,
  worktreeId,
  active,
  onPress
}: {
  hostId: string
  worktreeId: string
  active: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const pr = useCachedHostWorktrees(hostId)?.find((row) => row.worktreeId === worktreeId)?.linkedPR
  return (
    <NavBarButton
      icon={pr ? prStateIcon(pr.state) : GitBranch}
      active={active}
      accessibilityLabel={t('session.header.sourceControl', 'Source control')}
      onPress={onPress}
    />
  )
})

/** The tab the remembered strip says this opens on, named before the computer confirms it. */
function useOpeningTab(
  { bulkClose, terminalState }: MobileSessionHeaderController,
  tabs: readonly MobileSessionTabSummary[]
): MobileSessionTabSummary | undefined {
  const paneRequest = useSessionRouteRequest('paneKey', SESSION_PANE_INTENT_PARAM)
  // The route drops the pane once it is read, which can be before this bar mounts.
  const openedPane = useContext(SessionOpeningPaneContext)
  if (terminalState.terminalsLoaded) {
    return undefined
  }
  const tab = storedSessionTabForPane(bulkClose.visibleTabs, paneRequest?.value ?? openedPane)
  return tabs.find((row) => row.tab.id === tab?.id)
}

/** The open tab and workspace share one bar with navigation and session actions. */
export function MobileSessionHeader({
  controller,
  summaries,
  sidebar,
  motion,
  connectionIssue
}: {
  controller: MobileSessionHeaderController
  summaries: MobileSessionTabSummaryChannel
  sidebar: MobileSessionSidebar
  motion: SessionPageMotion
  /** Something is wrong with the connection, so the subtitle says what instead of the workspace. */
  connectionIssue: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { hostId, worktreeId, isFloatingWorkspaceRoute } = controller.route
  const { forceReconnectHost, connState } = controller.connection
  const { worktreeName } = controller.workspace
  const { setHeaderMoreActionsTarget } = controller.sheets
  const { canReturnToChat, handleBack, chatReturn } = controller.fileActions
  const { presentation } = controller
  const { pendingTab } = presentation
  const { redialing, redial } = useRedial(() => void forceReconnectHost(hostId))
  // The tap shows at once, before the link itself reports a dial.
  const answering = presentation.showConnectionRetry && redialing
  const showConnectionRetry = presentation.showConnectionRetry && !answering
  const terminalSummary = answering
    ? mobileSessionStatusLabel('reconnecting', t)
    : presentation.terminalSummary
  const statusDot = answering ? { state: 'reconnecting' as const } : presentation.statusDot
  const { routeBot, botStatus, itemsOnPhone, openBotPanel } = controller.bot
  const { activePanel, canDockPanel } = controller.screenLayout
  const { handlePanelTap } = controller.panelRoutes
  const { terminalResume } = controller.subscriptions
  const { activeSessionTab } = controller.selection
  const { activeSessionTabId } = controller.tabState
  // A switched-back terminal shows its last screen at once; only a slow catch-up shows the refresh line.
  const catchingUp = useSyncExternalStore(terminalResume.subscribe, terminalResume.anyCatchingUp)
  // While offline the header already says so; a resume queued for the reconnect isn't a refresh.
  const showRefreshLine = useRefreshHint(
    (catchingUp || pendingTab !== null) && connState === 'connected'
  )
  const inRail = useNavRail()
  const moreRef = useRef<HostInstance>(null)
  const titleRef = useRef<HostInstance>(null)
  // A bot's home trades ⋯ for its Items; in the side strip both fit, elsewhere the title still opens the menu, centred under it.
  const botItems = itemsOnPhone && routeBot ? routeBot : null
  const [menuUnderTitle, setMenuUnderTitle] = useState(false)
  const openMenu = (underTitle = false) => {
    setMenuUnderTitle(underTitle)
    controller.terminalWebview.stopTerminalScroll()
    controller.terminalSend.dismissSoftwareKeyboard()
    const scopeKey = mobileSessionHeaderMenuScopeKey(hostId, worktreeId)
    setHeaderMoreActionsTarget({ scopeKey, tabId: activeSessionTab?.id ?? null })
  }
  const revealSidebar = useHostSidebarReveal()
  // The side strip starts with Back on every screen.
  const inRail = useNavRail()
  const besideHostList = useContext(RouteBesideHostListContext)
  const showsBack = !besideHostList || canReturnToChat || chatReturn.canReturn
  const topChrome = useTopChromeSpace()
  // Why: the first tap must reach the bar with the keyboard open instead of only dismissing it (#5106).
  const keepsKeyboard = useKeyboardPersistingTaps('handled')
  // The clock only re-reads agent states; with no tabs there is nothing to age.
  const now = useNow(60_000, controller.bulkClose.visibleTabs.length > 0)
  const tabs = useMobileSessionTabSummaries(
    controller,
    routeBot?.bot ?? null,
    now,
    controller.nativeChat.nativeChatController.nativeChatPreWorkAgent
  )
  usePublishTabSummaries(summaries, tabs)
  const active = tabs.find((row) => row.tab.id === activeSessionTabId)
  const opening = useOpeningTab(controller, tabs)
  const titled = active ?? opening
  const workerLabel = useMobileWorkerLabelPlace(active?.tab)
  const swipe = useMobileSessionTabSwipe(
    motion,
    tabs,
    activeSessionTabId,
    controller.tabSwitching.switchSessionTab
  )
  usePrimedNeighbourChats(hostId, worktreeId, [swipe.previous?.tab, swipe.next?.tab])
  // On the web a drag's release also clicks the bar control it ended over; that click is the drag's.
  const press = (action: () => void) => () => {
    if (!swipe.tapIsDragEnd()) {
      action()
    }
  }
  const workspace = routeBot
    ? routeBot.bot.name
    : worktreeName || t('session.header.terminalTitle', 'Terminal')
  // A bot's place line says how it's doing (Paused, Working…), as its header always has.
  const place = routeBot && botStatus ? `${routeBot.bot.name} · ${botStatus.line}` : workspace
  const tabStatus = connectionIssue ? terminalSummary : place
  const tabSubtitle =
    workerLabel === 'header'
      ? `${t('session.workerAutoClose.badge', 'Worker')} · ${tabStatus}`
      : tabStatus
  const reveal = revealSidebar ? (
    <NavBarButton
      accessibilityLabel={t('session.header.showSidebar', 'Show sidebar')}
      icon={PanelLeftOpen}
      onPress={press(revealSidebar)}
    />
  ) : null
  const back = showsBack ? (
    <NavBarButton
      accessibilityLabel={
        canReturnToChat ? t('session.header.backToChat', 'Back to chat') : t('common.back', 'Back')
      }
      icon={ChevronLeft}
      onPress={press(handleBack)}
    />
  ) : null
  const leading = (
    <>
      {inRail ? back : reveal}
      {inRail ? reveal : back}
      {!routeBot && !pendingTab ? <AgentViewButton controller={controller} press={press} /> : null}
    </>
  )
  // The tab is the title; with none open, the workspace is.
  const title = pendingTab ? (
    <MobileSessionTitleBlock
      title={pendingTab.title}
      leading={
        <MobileSessionTabMark row={{ tab: pendingTab, agentId: pendingTab.agentId }} size={16} />
      }
      subtitle={tabStatus}
      status={connectionIssue ? statusDot : null}
      accessibilityLabel={pendingTab.title}
      showConnectionRetry={showConnectionRetry}
      onRetry={press(redial)}
    />
  ) : titled ? (
    <MobileSessionTitleBlock
      ref={titleRef}
      title={titled.title}
      forked={isForkedChatTab(titled.tab)}
      leading={sessionTitleTabMark(titled, routeBot?.avatar)}
      swipeBotAvatar={routeBot?.avatar}
      subtitle={tabSubtitle}
      status={connectionIssue ? statusDot : null}
      accessibilityLabel={[
        isForkedChatTab(titled.tab) ? mobileForkAccessibleName(titled.title, t) : titled.title,
        ...(workerLabel ? [t('session.workerAutoClose.badgeTooltip', 'Orchestration worker')] : [])
      ].join(', ')}
      onPress={active ? press(() => openMenu(true)) : undefined}
      showConnectionRetry={showConnectionRetry}
      onRetry={press(redial)}
      swipe={active ? swipe : undefined}
    />
  ) : (
    <MobileSessionTitleBlock
      title={workspace}
      leading={routeBot ? <MobileBotAvatar avatar={routeBot.avatar} size={18} /> : undefined}
      subtitle={routeBot && botStatus && !connectionIssue ? botStatus.line : terminalSummary}
      status={connectionIssue ? statusDot : null}
      accessibilityLabel={workspace}
      showConnectionRetry={showConnectionRetry}
      onRetry={press(redial)}
    />
  )
  // In the side strip one tab needs no switcher; what else it opened is in ⋯.
  const showsTabs =
    !inRail || tabs.length > 1 || pendingTab !== null || (sidebar.docked && sidebar.open)
  const trailing = (
    <>
      {inRail && !botItems && !isFloatingWorkspaceRoute ? (
        <SourceControlButton
          hostId={hostId}
          worktreeId={worktreeId}
          active={canDockPanel && activePanel === 'sourceControl'}
          onPress={press(() => handlePanelTap('sourceControl'))}
        />
      ) : null}
      {botItems ? (
        <NavBarButton
          icon={botItems.needsYou > 0 && !inRail ? ItemsNeedYouIcon : ItemsIcon}
          badge={inRail ? <CountBadge count={botItems.needsYou} /> : undefined}
          active={activePanel === 'items'}
          accessibilityLabel={
            botItems.needsYou > 0
              ? t('session.header.itemsNeedYou', 'Items, {{count}} need you', {
                  count: botItems.needsYou
                })
              : t('session.header.items', 'Items')
          }
          // Docked and open, it closes again as the sidebar row does.
          onPress={press(() =>
            activePanel === 'items' ? handlePanelTap('items') : openBotPanel({ tab: 'items' })
          )}
        />
      ) : null}
      {!botItems || inRail ? (
        <NavBarButton
          ref={moreRef}
          accessibilityLabel={t('session.header.moreActions', 'More session actions')}
          icon={MoreHorizontal}
          disabled={pendingTab !== null}
          onPress={press(() => openMenu())}
        />
      ) : null}
      {showsTabs ? (
        <MobileSessionTabsButton
          tabs={tabs}
          loaded={tabs.length > 0 || controller.terminalState.terminalsLoaded}
          activeTabId={activeSessionTabId}
          opening={pendingTab !== null && !isPendingTabListed(pendingTab, tabs)}
          active={sidebar.docked && sidebar.open}
          onPress={press(sidebar.toggle)}
        />
      ) : null}
    </>
  )
  // Over the keyboard the side strip has no ⋯ to open from.
  const underTitle = inRail ? menuUnderTitle : botItems !== null
  return (
    <View ref={topChrome.ref} style={barStyles.overChat} onLayout={topChrome.onLayout}>
      <GestureDetector gesture={swipe.gesture} touchAction="pan-y">
        <View ref={keepsKeyboard}>
          <SafeAreaView
            style={[
              // Every tab is one ground from the top: the header sits on the canvas, with no line under it.
              styles.sessionChrome,
              topChrome.space && {
                paddingLeft: topChrome.space.left,
                paddingRight: topChrome.space.right,
                minHeight: topChrome.space.minHeight
              }
            ]}
            edges={topChrome.space ? [] : ['top']}
          >
            <NavBar
              leading={leading}
              center={title}
              trailing={trailing}
              style={barStyles.inChrome}
            />
            {inRail ? (
              <SessionThreadsButton
                hostId={hostId}
                openPaneKey={sessionTabPaneKey(activeSessionTab)}
                onLeave={controller.markdownActions.requestLeaveSession}
              />
            ) : null}
            {showRefreshLine ? <NavBarRefreshLine /> : null}
          </SafeAreaView>
        </View>
      </GestureDetector>
      <MobileSessionHeaderMoreMenu
        controller={controller}
        tabs={tabs}
        anchorRef={underTitle ? titleRef : moreRef}
        align={underTitle ? 'center' : 'end'}
        onShowTabs={showsTabs ? undefined : sidebar.toggle}
      />
    </View>
  )
}

const barStyles = StyleSheet.create({
  // The chat runs on under it and comes later in the page, so it would take the header's taps.
  overChat: { zIndex: 1 },
  // The session chrome already draws the background.
  inChrome: {
    backgroundColor: 'transparent',
    borderBottomWidth: 0
  }
})

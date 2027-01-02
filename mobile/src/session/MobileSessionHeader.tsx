import type { MobileSessionGroups } from './mobile-session-groups'
import { useContext, useRef, useSyncExternalStore } from 'react'
import { StyleSheet, View, type HostInstance } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { GestureDetector } from 'react-native-gesture-handler'
import { ChevronLeft, MessageSquare, PanelLeftOpen, SquareTerminal } from 'lucide-react-native'
import { MobileBotAvatar } from '../bots/avatars/MobileBotAvatar'
import { NavBar, NavBarRefreshLine } from '../components/nav-bar/NavBar'
import { useRefreshHint } from '../query/refresh-hint'
import { asNavBarButton, NavBarButton } from '../components/nav-bar/NavBarButton'
import { useRedial } from '../components/host-connection/use-redial'
import { sessionChatStatusWord } from './session-connection-verdict'
import type { MobileHeldBot } from './native-chat/use-mobile-held-bot'
import { pickMobileNativeChatState } from './native-chat/status/mobile-native-chat-state'
import { useMobileNativeChatLimitReached } from './native-chat/status/use-mobile-native-chat-usage-limit'
import { mobileSessionStatusLabel } from '../transport/connection/mobile-session-connection-copy'
import {
  MobileSessionHeaderMoreMenu,
  type MobileSessionHeaderMoreMenuController
} from './MobileSessionHeaderMoreMenu'
import { mobileAgentViewSwitch } from './native-chat/conversation/mobile-native-chat-toggle-action'
import { MobileSessionTitleBlock, sessionTitleTabMark } from './MobileSessionTitleBlock'
import { MobileSessionTabMark } from './tabs/MobileSessionTabMark'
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
import type { SessionPageMotion } from './motion/use-session-page-motion'
import { mobileForkAccessibleName } from './fork/mobile-fork-marked-name'
import { stylesSheet } from './mobile-session-styles'
import { useTerminalRailGround } from '../terminal/session/accessory-keys/terminal-rail-ground'
import { useThemedStyles } from '../theme/themed-styles'
import { AppColorScheme } from '../theme/AppColorScheme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useSessionHeaderActions } from './use-session-header-actions'
import { useIsStepping, useOpensBeside } from '../navigation/open-beside'
import { useHostSidebarReveal } from '../layout/host-sidebar-reveal'
import { RouteBesideHostListContext } from '../navigation/route-shown'
import { useNavRail, useNavRailRoomOverKeyboard } from '../layout/nav-rail'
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
  const overKeyboard = useNavRailRoomOverKeyboard() !== null
  // With Feed's steps or the work beside a chat in the strip there is no room, and ⋯ has it too.
  const stepping = useIsStepping()
  const crowded = useOpensBeside() && (stepping || controller.screenLayout.canDockPanel)
  if (
    crowded ||
    // The strip then holds Back and what the message needs, one button each.
    (overKeyboard && showNativeChat) ||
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

/** What is wrong with the open chat, in a word and as the header's line; null while nothing is. */
function useChatState(
  { bot, nativeChat, presentation, workspace }: MobileSessionHeaderController,
  inChat: boolean,
  { connectionIssue, held }: { connectionIssue: boolean; held: MobileHeldBot['state'] | undefined }
): { word: string; line: string } | null {
  const t = useMobileTranslation()
  const { nativeChatUsageLimit, nativeChatStartFailureId } = nativeChat.nativeChatController
  const state = pickMobileNativeChatState({
    outage: connectionIssue,
    moving: held === 'moving',
    paused: held === 'paused',
    startFailed: nativeChatStartFailureId !== null,
    limit: useMobileNativeChatLimitReached(nativeChatUsageLimit)
  })
  // A failed start or send changes nothing about the chat itself.
  const word =
    state === 'outage'
      ? sessionChatStatusWord(presentation.connectionVerdict, presentation.presentedConnState, t)
      : state === 'moving' || state === 'paused'
        ? bot.botStatus?.line
        : state === 'limit'
          ? t('session.header.limitReached', 'Limit reached')
          : undefined
  if (!inChat || !word) {
    return null
  }
  const place = bot.routeBot?.bot.name ?? workspace.worktreeName
  return { word, line: place ? `${place} · ${word}` : word }
}

/** The open tab and workspace share one bar with navigation and session actions. */
export function MobileSessionHeader({
  controller,
  summaries,
  sidebar,
  motion,
  connectionIssue,
  held
}: {
  controller: MobileSessionHeaderController
  summaries: MobileSessionTabSummaryChannel
  sidebar: MobileSessionSidebar
  motion: SessionPageMotion
  /** Something is wrong with the connection, so the subtitle says what instead of the workspace. */
  connectionIssue: boolean
  /** Why the bot whose own chat is open takes no messages. */
  held: MobileHeldBot['state'] | undefined
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { hostId, worktreeId } = controller.route
  const { forceReconnectHost, connState } = controller.connection
  const { worktreeName } = controller.workspace
  const { canReturnToChat, handleBack, chatReturn } = controller.fileActions
  const { presentation } = controller
  const { pendingTab } = presentation
  const { redialing, redial } = useRedial(() => void forceReconnectHost(hostId))
  // The tap shows at once, before the link itself reports a dial.
  const answering = presentation.showConnectionRetry && redialing
  // A chat has the state in a word here and the way on above its message box.
  const inChat = controller.nativeChat.showNativeChat && !pendingTab
  const chat = useChatState(controller, inChat, { connectionIssue, held })
  const showConnectionRetry = presentation.showConnectionRetry && !answering && !inChat
  const terminalSummary = answering
    ? mobileSessionStatusLabel('reconnecting', t)
    : presentation.terminalSummary
  const statusDot = answering ? { state: 'reconnecting' as const } : presentation.statusDot
  const { routeBot, botStatus } = controller.bot
  const { terminalResume } = controller.subscriptions
  const { activeSessionTabId } = controller.tabState
  // A switched-back terminal shows its last screen at once; only a slow catch-up shows the refresh line.
  const catchingUp = useSyncExternalStore(terminalResume.subscribe, terminalResume.anyCatchingUp)
  // While offline the header already says so; a resume queued for the reconnect isn't a refresh.
  const showRefreshLine = useRefreshHint(
    (catchingUp || pendingTab !== null) && connState === 'connected'
  )
  const inRail = useNavRail()
  // A terminal's keys fill the side strip, so all but Back stays in the bar.
  const terminalGround = useTerminalRailGround(controller)
  const overKeyboard = useNavRailRoomOverKeyboard() !== null
  const titleRef = useRef<HostInstance>(null)
  const revealSidebar = useHostSidebarReveal()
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
  const { trailing, menu, openMenu } = useSessionHeaderActions(
    { controller, tabs, sidebar, inRail: inRail && terminalGround === null, titleRef },
    press
  )
  const workspace = routeBot
    ? routeBot.bot.name
    : worktreeName || t('session.header.terminalTitle', 'Terminal')
  // A bot's place line says how it's doing (Paused, Working…), as its header always has.
  const place = routeBot && botStatus ? `${routeBot.bot.name} · ${botStatus.line}` : workspace
  const tabStatus = chat?.line ?? (connectionIssue ? terminalSummary : place)
  const headerDot = connectionIssue && !inChat ? statusDot : null
  const tabSubtitle =
    workerLabel === 'header'
      ? `${t('session.workerAutoClose.badge', 'Worker')} · ${tabStatus}`
      : tabStatus
  const reveal =
    revealSidebar && !(overKeyboard && showsBack) ? (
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
  const viewSwitch =
    !routeBot && !pendingTab ? <AgentViewButton controller={controller} press={press} /> : null
  // The side strip starts with Back on every screen.
  const leading = (
    <>
      {inRail ? back : reveal}
      {inRail ? reveal : back}
      {terminalGround === null ? viewSwitch : null}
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
      status={headerDot}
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
      endsInState={chat !== null}
      subtitle={tabSubtitle}
      status={headerDot}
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
      subtitle={
        chat?.word ?? (routeBot && botStatus && !connectionIssue ? botStatus.line : terminalSummary)
      }
      endsInState={chat !== null}
      status={headerDot}
      accessibilityLabel={workspace}
      showConnectionRetry={showConnectionRetry}
      onRetry={press(redial)}
    />
  )
  return (
    <View ref={topChrome.ref} style={barStyles.overChat} onLayout={topChrome.onLayout}>
      <GestureDetector gesture={swipe.gesture} touchAction="pan-y">
        <View ref={keepsKeyboard}>
          <SafeAreaView
            style={[
              // Every tab is one ground from the top: the header sits on the canvas, with no line under it.
              styles.sessionChrome,
              terminalGround !== null && { backgroundColor: terminalGround },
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
              trailing={
                terminalGround === null ? (
                  trailing
                ) : (
                  <>
                    {viewSwitch}
                    {trailing}
                  </>
                )
              }
              trailingInBar={terminalGround !== null}
              style={[
                barStyles.inChrome,
                terminalGround !== null && { backgroundColor: terminalGround }
              ]}
            />
            {showRefreshLine ? <NavBarRefreshLine /> : null}
          </SafeAreaView>
        </View>
      </GestureDetector>
      <AppColorScheme>
        <MobileSessionHeaderMoreMenu controller={controller} tabs={tabs} {...menu} />
      </AppColorScheme>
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

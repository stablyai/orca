import { useMemo, useRef, useSyncExternalStore } from 'react'
import { StyleSheet, View, type HostInstance } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { ChevronLeft, ListChecks, MoreHorizontal, PanelLeftOpen } from 'lucide-react-native'
import { MobileBotAvatar } from '../bots/MobileBotAvatar'
import { NAV_BAR_HEIGHT, NavBar, NavBarRefreshLine } from '../components/nav-bar/NavBar'
import { useRefreshHint } from '../query/refresh-hint'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { MobileSessionHeaderMoreMenu } from './MobileSessionHeaderMoreMenu'
import { mobileSessionHeaderMenuScopeKey } from './mobile-header-menu-target'
import { MobileSessionTitleBlock } from './MobileSessionTitleBlock'
import { MobileSessionTabMark } from './tabs/MobileSessionTabMark'
import { MobileSessionTabsButton } from './tabs/MobileSessionTabsButton'
import { MobileSessionTabStrip } from './tabs/MobileSessionTabStrip'
import { useSessionTabStripSettingsFollowingShell } from './tabs/session-tab-strip-settings'
import { useResponsiveLayout } from '../layout/responsive-layout'
import { spacing } from '../theme/mobile-theme'
import { isForkedChatTab } from './tabs/mobile-session-tab-rows'
import { useMobileSessionTabSwipe } from './tabs/use-mobile-session-tab-swipe'
import {
  useMobileSessionTabSummaries,
  usePublishTabSummaries,
  type MobileSessionTabSummaryChannel
} from './tabs/use-mobile-session-tab-summaries'
import { useNow } from '../hooks/use-now'
import type { MobileSessionSidebar } from './tabs/use-mobile-session-sidebar'
import { mobileForkAccessibleName } from './fork/mobile-fork-marked-name'
import { stylesSheet } from './mobile-session-styles'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useHostSidebarReveal } from '../layout/host-sidebar-reveal'
import type { MobileSessionController } from './use-mobile-session-controller'
import { useTopChromeSpace } from '../layout/use-top-chrome-space'
import { useKeyboardPersistingTaps } from '../platform/keyboard/keyboard-persisting-taps'

/**
 * One 52 pt bar: back, the open tab (the workspace under it), ⋯ (a bot's Items), and the tab count
 * that opens the sidebar. Opted in, a sideways phone or a tablet shows the tabs themselves instead.
 */
export function MobileSessionHeader({
  controller,
  summaries,
  sidebar,
  connectionIssue
}: {
  controller: MobileSessionController
  summaries: MobileSessionTabSummaryChannel
  sidebar: MobileSessionSidebar
  /** Something is wrong with the connection, so the subtitle says what instead of the workspace. */
  connectionIssue: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const {
    hostId,
    worktreeId,
    forceReconnectHost,
    worktreeName,
    setHeaderMoreActionsTarget,
    requestLeaveSession,
    showConnectionRetry,
    terminalSummary,
    routeBot,
    botStatus,
    itemsOnPhone,
    activePanel,
    handlePanelTap,
    openBotPanel,
    terminalResume,
    connState,
    statusDot,
    activeSessionTab,
    activeSessionTabId,
    activeSessionTabIdRef,
    openAfterKeyboardDismiss
  } = controller
  // A switched-back terminal shows its last screen at once; only a slow catch-up shows the refresh line.
  const catchingUp = useSyncExternalStore(terminalResume.subscribe, terminalResume.anyCatchingUp)
  // While offline the header already says so; a resume queued for the reconnect isn't a refresh.
  const showRefreshLine = useRefreshHint(catchingUp && connState === 'connected')
  const moreRef = useRef<HostInstance>(null)
  const titleRef = useRef<HostInstance>(null)
  const layout = useResponsiveLayout()
  const tabStripSettings = useSessionTabStripSettingsFollowingShell()
  const tabStrip = tabStripSettings.shown && (layout.isLandscapePhone || layout.isTabletLayout)
  // A bot's home trades ⋯ for its Items; the title still opens the menu, centred under it.
  const botItems = itemsOnPhone && routeBot ? routeBot : null
  const openMenu = () => {
    const expectedTabId = activeSessionTab?.id ?? null
    const scopeKey = mobileSessionHeaderMenuScopeKey(hostId, worktreeId)
    openAfterKeyboardDismiss(() => {
      if (expectedTabId !== null && activeSessionTabIdRef.current !== expectedTabId) {
        return
      }
      setHeaderMoreActionsTarget({ scopeKey, tabId: expectedTabId })
    })
  }
  const revealSidebar = useHostSidebarReveal()
  const topChrome = useTopChromeSpace()
  // Why: the first tap must reach the bar with the keyboard open instead of only dismissing it (#5106).
  const keepsKeyboard = useKeyboardPersistingTaps('handled')
  // The clock only re-reads agent states; with no tabs there is nothing to age.
  const now = useNow(60_000, controller.visibleTabs.length > 0)
  const tabs = useMobileSessionTabSummaries(controller, routeBot?.bot ?? null, now)
  usePublishTabSummaries(summaries, tabs)
  const active = tabs.find((row) => row.tab.id === activeSessionTabId)
  const swipe = useMobileSessionTabSwipe(tabs, activeSessionTabId, controller.switchSessionTab)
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
  const leading = (
    <>
      {revealSidebar ? (
        <NavBarButton
          accessibilityLabel={t('session.header.showSidebar', 'Show sidebar')}
          icon={PanelLeftOpen}
          onPress={press(revealSidebar)}
        />
      ) : null}
      <NavBarButton
        accessibilityLabel={t('session.header.backToWorktrees', 'Back to worktrees')}
        icon={ChevronLeft}
        onPress={press(requestLeaveSession)}
      />
    </>
  )
  // The tab is the title; with none open, the workspace is.
  const title = active ? (
    <MobileSessionTitleBlock
      ref={titleRef}
      title={active.title}
      forked={isForkedChatTab(active.tab)}
      leading={<MobileSessionTabMark row={active} size={16} />}
      subtitle={connectionIssue ? terminalSummary : place}
      status={connectionIssue ? statusDot : null}
      accessibilityLabel={
        isForkedChatTab(active.tab) ? mobileForkAccessibleName(active.title, t) : active.title
      }
      onPress={press(openMenu)}
      showConnectionRetry={showConnectionRetry}
      onRetry={press(retry)}
      swipe={swipe}
    />
  ) : (
    <MobileSessionTitleBlock
      title={workspace}
      leading={routeBot ? <MobileBotAvatar avatar={routeBot.avatar} size={18} /> : undefined}
      subtitle={routeBot && botStatus && !connectionIssue ? botStatus.line : terminalSummary}
      status={connectionIssue ? statusDot : null}
      accessibilityLabel={workspace}
      showConnectionRetry={showConnectionRetry}
      onRetry={press(retry)}
    />
  )
  function retry() {
    if (hostId && forceReconnectHost) {
      void forceReconnectHost(hostId)
    }
  }
  const itemsButton = botItems ? (
    <NavBarButton
      icon={ListChecks}
      active={activePanel === 'items'}
      accessibilityLabel={
        botItems.needsYou > 0
          ? t('session.header.itemsNeedYou', 'Items, {{count}} need you', {
              count: botItems.needsYou
            })
          : t('session.header.items', 'Items')
      }
      badge={{ count: botItems.needsYou, color: colors.agentQuestion }}
      // Docked and open, it closes again as the sidebar row does.
      onPress={press(() =>
        activePanel === 'items' ? handlePanelTap('items') : openBotPanel({ tab: 'items' })
      )}
    />
  ) : null
  const moreButton = (
    <NavBarButton
      ref={moreRef}
      accessibilityLabel={t('session.header.moreActions', 'More session actions')}
      icon={MoreHorizontal}
      onPress={press(openMenu)}
    />
  )
  const tabsButton = (
    <MobileSessionTabsButton
      tabs={tabs}
      activeTabId={activeSessionTabId}
      active={sidebar.docked && sidebar.open}
      onPress={press(sidebar.toggle)}
    />
  )
  const trailing = (
    <>
      {itemsButton ?? moreButton}
      {tabsButton}
    </>
  )
  // A connection issue keeps the title: it carries the status and Retry the banner leaves to it.
  const stripBar =
    tabStrip && tabs.length > 0 && !connectionIssue ? (
      <View style={barStyles.stripBar}>
        <View style={barStyles.stripSide}>{leading}</View>
        <MobileSessionTabStrip
          tabs={tabs}
          activeTabId={activeSessionTabId}
          size={tabStripSettings.size}
          onPick={(tab) => controller.switchSessionTab(tab)}
        />
        <View style={barStyles.stripSide}>
          {itemsButton}
          {/* With no title to open it, the menu keeps its own button. */}
          {moreButton}
          {tabsButton}
        </View>
      </View>
    ) : null
  const noSwipe = useMemo(() => Gesture.Pan().enabled(false), [])
  const bar = stripBar ?? (
    <NavBar leading={leading} center={title} trailing={trailing} style={barStyles.inChrome} />
  )
  return (
    <View ref={topChrome.ref} onLayout={topChrome.onLayout}>
      {/* The strip scrolls sideways itself, so the bar's tab swipe is off while it shows. */}
      <GestureDetector gesture={stripBar ? noSwipe : swipe.gesture} touchAction="pan-y">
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
            {bar}
            {showRefreshLine ? <NavBarRefreshLine /> : null}
          </SafeAreaView>
        </View>
      </GestureDetector>
      <MobileSessionHeaderMoreMenu
        controller={controller}
        // Under a bot's Items the menu hangs from the title, which opens it.
        anchorRef={botItems && !stripBar ? titleRef : moreRef}
        align={botItems && !stripBar ? 'center' : 'end'}
      />
    </View>
  )
}

const barStyles = StyleSheet.create({
  // The session chrome already draws the background.
  inChrome: {
    backgroundColor: 'transparent',
    borderBottomWidth: 0
  },
  // NavBar's band, with the tabs taking every point the buttons leave.
  stripBar: {
    height: NAV_BAR_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md
  },
  stripSide: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm }
})

import { useSyncExternalStore } from 'react'
import { StyleSheet, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { GestureDetector } from 'react-native-gesture-handler'
import {
  ChevronLeft,
  Layers,
  ListChecks,
  MoreHorizontal,
  PanelLeftOpen
} from '../components/icons/app-icons'
import { MobileBotAvatar } from '../bots/MobileBotAvatar'
import { NavBar, NavBarRefreshLine } from '../components/nav-bar/NavBar'
import { useRefreshHint } from '../query/refresh-hint'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { useSessionMoreMenu } from './MobileSessionHeaderMoreMenu'
import { NativeMenu } from '../components/menu/NativeMenu'
import { statusDotColor } from '../components/feedback/StatusDot'
import { MobileSessionTitleBlock } from './MobileSessionTitleBlock'
import { MobileSessionTabMark } from './tabs/MobileSessionTabMark'
import { MobileSessionTabsButton } from './tabs/MobileSessionTabsButton'
import { countMobileSessionDesktopTabs, isForkedChatTab } from './tabs/mobile-session-tab-rows'
import { mobileTabCountLabel } from './tabs/mobile-tab-count-label'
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
import { spacing } from '../theme/mobile-theme'
import { useKeyboardPersistingTaps } from '../platform/keyboard/keyboard-persisting-taps'
import { useResponsiveLayout } from '../layout/responsive-layout'
import { usePageHeaderClaim } from '../platform/page-header/page-header-claim'

/** Back, the open tab (the workspace under it), ⋯ (and a bot's Items), and the tabs button that opens the sidebar; the shell draws it natively. */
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
    forceReconnectHost,
    worktreeName,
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
    activeSessionTabId
  } = controller
  // A switched-back terminal shows its last screen at once; only a slow catch-up shows the refresh line.
  const catchingUp = useSyncExternalStore(terminalResume.subscribe, terminalResume.anyCatchingUp)
  // While offline the header already says so; a resume queued for the reconnect isn't a refresh.
  const showRefreshLine = useRefreshHint(catchingUp && connState === 'connected')
  // A bot's home trades ⋯ for its Items in the drawn bar; the title still opens the menu there.
  const botItems = itemsOnPhone && routeBot ? routeBot : null
  const moreMenu = useSessionMoreMenu(controller)
  const layout = useResponsiveLayout()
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
  const subtitle = active
    ? connectionIssue
      ? terminalSummary
      : place
    : routeBot && botStatus && !connectionIssue
      ? botStatus.line
      : terminalSummary
  const moreLabel = t('session.header.moreActions', 'More session actions')
  const itemsLabel = botItems
    ? botItems.needsYou > 0
      ? t('session.header.itemsNeedYou', 'Items, {{count}} need you', {
          count: botItems.needsYou
        })
      : t('session.header.items', 'Items')
    : ''
  // Docked and open, it closes again as the sidebar row does.
  const toggleItems = () =>
    activePanel === 'items' ? handlePanelTap('items') : openBotPanel({ tab: 'items' })
  const tabCount = countMobileSessionDesktopTabs(tabs)
  const tabsNeedYou = countMobileSessionDesktopTabs(
    tabs.filter((row) => row.tab.id !== activeSessionTabId && row.group === 'needs-you')
  )
  const tabsLabel =
    tabsNeedYou > 0
      ? `${mobileTabCountLabel(t, tabCount)}, ${
          tabsNeedYou === 1
            ? t('session.tabBar.needYou_one', '{{count}} needs you', { count: tabsNeedYou })
            : t('session.tabBar.needYou_other', '{{count}} need you', { count: tabsNeedYou })
        }`
      : mobileTabCountLabel(t, tabCount)
  // Beside the docked sidebar the bar stays the page's own, as it holds the sidebar's controls.
  const native = usePageHeaderClaim(
    layout.isWideLayout
      ? null
      : {
          title: active ? active.title : workspace,
          onBack: requestLeaveSession,
          subtitle: subtitle
            ? {
                text: subtitle,
                dotColor: connectionIssue
                  ? statusDotColor(colors, statusDot.state, statusDot.verdict)
                  : undefined
              }
            : undefined,
          actions: [
            ...(botItems
              ? [
                  {
                    id: 'items',
                    icon: ListChecks,
                    label: itemsLabel,
                    badge: botItems.needsYou,
                    onPress: toggleItems
                  }
                ]
              : []),
            { id: 'more', icon: MoreHorizontal, label: moreLabel, menu: moreMenu.groups },
            {
              id: 'tabs',
              icon: Layers,
              label: tabsLabel,
              badge: tabsNeedYou,
              onPress: sidebar.toggle
            }
          ]
        }
  )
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
  function retry() {
    if (hostId && forceReconnectHost) {
      void forceReconnectHost(hostId)
    }
  }
  if (native) {
    // The shell's bar holds the title and status; only Reconnect needs a row of its own.
    return (
      <View ref={topChrome.ref} onLayout={topChrome.onLayout}>
        {showConnectionRetry ? (
          <View style={barStyles.statusRow}>
            <MobileSessionTitleBlock
              title={active ? active.title : workspace}
              subtitle={t('session.header.reconnectToDesktop', 'Reconnect to desktop')}
              status={statusDot}
              accessibilityLabel={active ? active.title : workspace}
              showConnectionRetry
              onRetry={retry}
              statusOnly
            />
          </View>
        ) : null}
        {showRefreshLine ? <NavBarRefreshLine /> : null}
      </View>
    )
  }
  // The tab is the title, which opens the menu; with none open, the workspace is.
  const title = active ? (
    <NativeMenu
      groups={moreMenu.groups}
      onOpenChange={moreMenu.onOpenChange}
      style={barStyles.titleMenu}
    >
      {(openMenu) => (
        <MobileSessionTitleBlock
          title={active.title}
          forked={isForkedChatTab(active.tab)}
          leading={<MobileSessionTabMark row={active} size={16} />}
          subtitle={subtitle}
          status={connectionIssue ? statusDot : null}
          accessibilityLabel={
            isForkedChatTab(active.tab) ? mobileForkAccessibleName(active.title, t) : active.title
          }
          onPress={press(openMenu)}
          showConnectionRetry={showConnectionRetry}
          onRetry={press(retry)}
          swipe={swipe}
        />
      )}
    </NativeMenu>
  ) : (
    <MobileSessionTitleBlock
      title={workspace}
      leading={routeBot ? <MobileBotAvatar avatar={routeBot.avatar} size={18} /> : undefined}
      subtitle={subtitle}
      status={connectionIssue ? statusDot : null}
      accessibilityLabel={workspace}
      showConnectionRetry={showConnectionRetry}
      onRetry={press(retry)}
    />
  )
  const trailing = (
    <>
      {botItems ? (
        <NavBarButton
          icon={ListChecks}
          active={activePanel === 'items'}
          accessibilityLabel={itemsLabel}
          badge={{ count: botItems.needsYou, color: colors.agentQuestion }}
          onPress={press(toggleItems)}
        />
      ) : (
        <NativeMenu groups={moreMenu.groups} onOpenChange={moreMenu.onOpenChange}>
          {(openMenu) => (
            <NavBarButton
              accessibilityLabel={moreLabel}
              icon={MoreHorizontal}
              onPress={press(openMenu)}
            />
          )}
        </NativeMenu>
      )}
      <MobileSessionTabsButton
        tabs={tabs}
        activeTabId={activeSessionTabId}
        active={sidebar.docked && sidebar.open}
        onPress={press(sidebar.toggle)}
      />
    </>
  )
  // The page's own bar: outside the shell, or beside the docked sidebar.
  return (
    <View ref={topChrome.ref} onLayout={topChrome.onLayout}>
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
            {showRefreshLine ? <NavBarRefreshLine /> : null}
          </SafeAreaView>
        </View>
      </GestureDetector>
    </View>
  )
}

const barStyles = StyleSheet.create({
  // The session chrome already draws the background.
  inChrome: {
    backgroundColor: 'transparent',
    borderBottomWidth: 0
  },
  titleMenu: { maxWidth: '100%' },
  statusRow: { alignItems: 'center', paddingVertical: spacing.xs }
})

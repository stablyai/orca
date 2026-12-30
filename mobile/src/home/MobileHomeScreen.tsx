import { useCallback, useMemo, useRef, useState } from 'react'
import { Alert, View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAppScreenFocus, useAppScreenFocused } from '../navigation/use-app-screen-focus'
import { useBackClaim } from '../navigation/use-back-claim'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { startsWithSignIn, usePhoneAccountState } from '../account/phone-account'
import { AccountStartScreen } from '../account/screens/AccountStartScreen'
import { useMobileDictationClearance } from '../dictation/mobile-dictation-host-context'
import { useAgentListRowActions } from '../agents/use-agent-list-row-actions'
import { useOpenMobileAccounts } from '../accounts/use-open-mobile-accounts'
import { useOpenMobileAutomations } from '../automations/use-open-mobile-automations'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { newWorkspaceOverlayHref } from '../new-workspace/new-workspace-overlay-route'
import { openPairingWithCode } from '../pairing/open-pairing-with-code'
import { useMobileHomeData } from './use-mobile-home-data'
import { useHomeReconnect } from './use-home-computer-actions'
import { useHomeSparePage } from './use-home-spare-page'
import { HOME_BAR_SLOTS, useHomeTabOrder } from './tabs/home-tab-order'
import { HOME_TABS, type HomeTabId } from './tabs/home-tabs'
import { MobileHomeAgentsTab } from './tabs/MobileHomeAgentsTab'
import { useHomeTabs } from './tabs/use-home-tabs'
import {
  MobileHomeAutomationsTab,
  type HomeAutomationTarget
} from './tabs/MobileHomeAutomationsTab'
import { MobileHomeBotsTab } from './tabs/MobileHomeBotsTab'
import { HomeNewBotSheet } from './bots/HomeNewBotSheet'
import { homeNewBotComputers, type HomeBotRow } from './bots/home-bot-rows'
import { botGroupRouteHref } from '../bots/bot-group-room-host'
import { holdsStoredBotHomeChat } from '../bots/chats/stored-bot-home-chat'
import { HomeActivityMovedCard, useActivityMovedNote } from './HomeActivityMovedCard'
import { HomeBottomNotices } from './HomeBottomNotices'
import { useRecordHomeUse } from './use-record-home-use'
import { useSoftKeyboard } from '../platform/keyboard/keyboard-occlusion'
import { botLinkPublishGeneration, subscribeToPendingBotLink } from '../bots/links/pending-bot-link'
import { useOpenBotHome } from '../bots/chats/use-open-bot-home'
import { MobileHomeFab } from './tabs/MobileHomeFab'
import { MobileHomeNavigation } from './tabs/MobileHomeNavigation'
import { HomeTabBarUnderKeyboard, HomeTabPane } from './tabs/MobileHomeTabBar'
import { MobileHomeActivityTab } from './tabs/MobileHomeActivityTab'
import { MobileHomeUsageTab } from './tabs/MobileHomeUsageTab'
import { MobileHomeWorkspacesTab } from './tabs/MobileHomeWorkspacesTab'

// Floating button height (56), gap above the tab bar, hitSlop (6), and breathing room for trailing controls.
const FAB_CLEARANCE = 56 + spacing.lg + 6 + spacing.md

function useHomeFocus(cancelBot: () => void): boolean {
  useAppScreenFocus(
    useCallback(() => {
      let generation = botLinkPublishGeneration()
      const unsubscribe = subscribeToPendingBotLink(() => {
        const latest = botLinkPublishGeneration()
        if (latest !== generation) {
          generation = latest
          cancelBot()
        }
      })
      return () => {
        unsubscribe()
        cancelBot()
      }
    }, [cancelBot])
  )
  return useAppScreenFocused()
}

export function MobileHomeScreen() {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { tab, first, visitedTabs, selectTab: switchTab } = useHomeTabs()
  const data = useMobileHomeData({ readAllBotAsks: tab === 'bots' || tab === 'activity' })
  useRecordHomeUse(data)
  const activityInMore = !useHomeTabOrder().order.slice(0, HOME_BAR_SLOTS).includes('activity')
  const activityNote = useActivityMovedNote(activityInMore, tab === 'activity')
  const [noteTop, setNoteTop] = useState(0)
  const keyboardUp = useSoftKeyboard().visible
  const signInFirst = startsWithSignIn(usePhoneAccountState())
  // A list that could not be read is empty too, but not proof that nothing is paired.
  const atStart = signInFirst && data.hostCatalogAuthoritative && data.hostCatalog.length === 0
  const { sortedHosts, applyAgentActivity } = data
  useHomeSparePage(data.hostCatalogLoaded ? sortedHosts.map((host) => host.id) : [])
  const insets = useSafeAreaInsets()
  const openMobileAutomations = useOpenMobileAutomations()
  const openMobileAccounts = useOpenMobileAccounts()
  const reconnectHost = useHomeReconnect(sortedHosts)
  const [automationTarget, setAutomationTarget] = useState<HomeAutomationTarget | null>(null)
  const [newBotOpen, setNewBotOpen] = useState(false)
  const openBotHome = useOpenBotHome({ standalone: true })
  const [tabBarHeight, setTabBarHeight] = useState(0)
  const [agentsBarHeight, setAgentsBarHeight] = useState(0)
  const [workspacesBarHeight, setWorkspacesBarHeight] = useState(0)
  const [botsBarHeight, setBotsBarHeight] = useState(0)
  // An older tap cannot open a chat after leaving Home or making another choice.
  const botTap = useRef(0)
  const [openingBot, setOpeningBot] = useState(false)
  const cancelBot = useCallback(() => {
    botTap.current += 1
    setOpeningBot(false)
  }, [])
  const cancelOpening = openingBot ? cancelBot : null
  const selectTab = useCallback(
    (next: HomeTabId) => {
      cancelBot()
      switchTab(next)
    },
    [cancelBot, switchTab]
  )
  const focused = useHomeFocus(cancelBot)
  const automationsHasFab =
    automationTarget != null && data.hostStates[automationTarget.hostId] === 'connected'
  // What Home's bottom chrome covers: the tab bar, plus the open tab's bar or button above it.
  const barHeights: Partial<Record<HomeTabId, number>> = {
    agents: agentsBarHeight,
    workspaces: workspacesBarHeight,
    bots: botsBarHeight,
    automations: automationsHasFab ? FAB_CLEARANCE : 0
  }
  const bottomCovered = tabBarHeight + (barHeights[tab] ?? 0)
  // The pill floats over whatever screen is on top, so only a focused Home asks it to clear Home's bars.
  useMobileDictationClearance(focused && !atStart ? bottomCovered : 0)
  const agentActions = useAgentListRowActions(sortedHosts, applyAgentActivity)

  // Android Back from another tab returns to the first one before it leaves the app.
  useBackClaim(
    focused && !atStart && (openingBot || tab !== first)
      ? () => {
          if (openingBot) {
            cancelBot()
          } else {
            selectTab(first)
          }
          return true
        }
      : null,
    'screen-guard'
  )

  const { router, bots, allClients } = data
  const pairDesktop = useCallback(() => router.push('/pair-scan'), [router])
  const pastePairingCode = useCallback(
    (code: string) => {
      openPairingWithCode(code, router)
    },
    [router]
  )
  const openBot = useCallback(
    async (row: HomeBotRow, paneKey?: string) => {
      const tap = ++botTap.current
      setOpeningBot(false)
      if (row.kind === 'shared') {
        // A shared agent opens while its owner's computer is away: its page says so.
        router.push(
          `/h/${encodeURIComponent(row.pairedHostId)}/shared/${encodeURIComponent(row.environmentId)}`
        )
        return
      }
      if (row.offline) {
        const stored = row.kind === 'bot' && (await holdsStoredBotHomeChat(row, row.bot))
        if (tap !== botTap.current) {
          return
        }
        if (!stored) {
          Alert.alert(
            t('bots.list.cantReach', 'Can’t reach {{host}}. Its bots show when it’s back.', {
              host: row.hostLabel
            })
          )
          return
        }
      }
      if (row.kind === 'bot') {
        openBotHome(row, row.bot, {
          ...(row.offline ? { offline: true } : { paneKey }),
          onWaiting: setOpeningBot,
          current: () => tap === botTap.current
        })
      } else {
        router.push(botGroupRouteHref(row.pairedHostId, row.group.id, row.executionHost))
      }
    },
    [openBotHome, router, t]
  )
  // + shows only when a connected computer takes a new bot; the tab's lines say why not.
  const canCreateBot = useMemo(
    () => homeNewBotComputers(bots, t).some((computer) => computer.refusal === undefined),
    [bots, t]
  )
  const openNewBot = useCallback(() => setNewBotOpen(true), [])
  const clientOf = useCallback(
    (pairedHostId: string) =>
      allClients.find((entry) => entry.hostId === pairedHostId)?.client ?? null,
    [allClients]
  )
  const newWorkspace = () =>
    data.router.push(newWorkspaceOverlayHref(data.connectedHosts.map((host) => host.id)))
  const automationsBottomInset = spacing.xl + (automationsHasFab ? FAB_CLEARANCE : 0)

  if (atStart) {
    return <AccountStartScreen />
  }

  return (
    // Agent rows swipe; no gesture root sits above Home.
    <GestureHandlerRootView style={styles.fill}>
      <SafeAreaView style={styles.container} edges={['top']}>
        <View style={styles.fill}>
          {HOME_TABS.map((id) =>
            visitedTabs.has(id) ? (
              <HomeTabPane key={id} visible={id === tab} spinnerActive={focused && id === tab}>
                {id === 'bots' ? (
                  <MobileHomeBotsTab
                    onCancelOpening={cancelBot}
                    showOpening={id === tab && !agentActions.message && openingBot}
                    data={data}
                    bottomInset={spacing.xl}
                    active={id === tab}
                    screenFocused={focused}
                    onBarHeightChange={setBotsBarHeight}
                    onPairDesktop={pairDesktop}
                    onReconnect={reconnectHost}
                    onOpenHosts={() => router.push('/host-settings')}
                    agentHandlers={agentActions.handlers}
                    onPastePairingCode={pastePairingCode}
                    onNewBot={canCreateBot ? openNewBot : undefined}
                    onNewChat={data.connectedHosts.length > 0 ? newWorkspace : undefined}
                    onOpenBot={openBot}
                  />
                ) : id === 'agents' ? (
                  <MobileHomeAgentsTab
                    data={data}
                    handlers={agentActions.handlers}
                    active={id === tab}
                    onBarHeightChange={setAgentsBarHeight}
                    onNewWorkspace={data.connectedHosts.length > 0 ? newWorkspace : undefined}
                  />
                ) : id === 'workspaces' ? (
                  <MobileHomeWorkspacesTab
                    data={data}
                    active={id === tab}
                    onBarHeightChange={setWorkspacesBarHeight}
                    onNewWorkspace={data.connectedHosts.length > 0 ? newWorkspace : undefined}
                  />
                ) : id === 'usage' ? (
                  <MobileHomeUsageTab
                    active={id === tab}
                    hosts={sortedHosts}
                    connectedHosts={data.connectedHosts}
                    hostCatalog={data.hostCatalog}
                    hostCatalogLoaded={data.hostCatalogLoaded}
                    hostCatalogAuthoritative={data.hostCatalogAuthoritative}
                    hostStates={data.hostStates}
                    accountsByHost={data.accountsByHost}
                    stats={data.stats}
                    bottomInset={spacing.xl}
                    onOpenAccounts={openMobileAccounts}
                  />
                ) : id === 'activity' ? (
                  <MobileHomeActivityTab
                    data={data}
                    agentHandlers={agentActions.handlers}
                    active={focused && id === tab}
                  />
                ) : (
                  <MobileHomeAutomationsTab
                    active={id === tab}
                    screenFocused={focused}
                    hosts={sortedHosts}
                    connectedHosts={data.connectedHosts}
                    hostCatalog={data.hostCatalog}
                    hostCatalogLoaded={data.hostCatalogLoaded}
                    hostCatalogAuthoritative={data.hostCatalogAuthoritative}
                    hostStates={data.hostStates}
                    bottomInset={automationsBottomInset}
                    onOpenAutomation={openMobileAutomations}
                    onHostChange={setAutomationTarget}
                  />
                )}
              </HomeTabPane>
            ) : null
          )}
          <MobileHomeFab
            visible={tab === 'automations' && automationsHasFab}
            accessibilityLabel={t('home.automationsTab.newAutomation', 'New automation')}
            bottom={spacing.lg}
            onPress={() =>
              automationsHasFab &&
              openMobileAutomations(automationTarget.hostId, {
                create: true,
                server: automationTarget.server
              })
            }
          />
        </View>
        <View onLayout={(event) => setTabBarHeight(event.nativeEvent.layout.height)}>
          <HomeTabBarUnderKeyboard focused={focused}>
            <MobileHomeNavigation
              focused={focused}
              active={tab}
              bottomInset={insets.bottom}
              agentsBadge={data.agentsNeedingYou.length > 0}
              botsBadge={data.botAsks > 0}
              connectedHosts={data.connectedHosts}
              onSelect={selectTab}
            />
          </HomeTabBarUnderKeyboard>
        </View>
        {agentActions.sheet}
        <HomeNewBotSheet
          visible={newBotOpen}
          bots={bots}
          clientOf={clientOf}
          onClose={() => setNewBotOpen(false)}
        />
      </SafeAreaView>
      {focused && activityNote.shown && !keyboardUp && data.hostCatalog.length > 0 ? (
        <HomeActivityMovedCard
          tabBarHeight={tabBarHeight}
          bottomCovered={bottomCovered}
          onOpen={() => selectTab('activity')}
          onDismiss={activityNote.dismiss}
          onTopChange={setNoteTop}
        />
      ) : null}
      <HomeBottomNotices
        message={agentActions.message}
        onCancel={tab === 'bots' ? null : cancelOpening}
        bottomInset={Math.max(bottomCovered, noteTop)}
      />
    </GestureHandlerRootView>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Settings' grouped grey, so Home's white groups read in light.
  container: { flex: 1, backgroundColor: colors.groupedPage },
  fill: { flex: 1 }
}))

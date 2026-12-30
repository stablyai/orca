import { useCallback, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Alert, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAppScreenFocus, useAppScreenFocused } from '../navigation/use-app-screen-focus'
import { useBackClaim } from '../navigation/use-back-claim'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { startsWithSignIn, usePhoneAccountState } from '../account/phone-account'
import { AccountStartScreen } from '../account/screens/AccountStartScreen'
import { useOpenMobileAccounts } from '../accounts/use-open-mobile-accounts'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { getHostListActionSheetActions } from '../host-list-action-sheet-actions'
import { triggerError, triggerMediumImpact } from '../platform/haptics/haptics'
import { useMobileDictationClearance } from '../dictation/mobile-dictation-host-context'
import { ACTIVITY_UNREAD_TOGGLE_HEIGHT } from '../activity/MobileActivityUnreadToggle'
import { useShowPutAside } from '../agents/threads/use-show-put-aside'
import { useAgentListRowActions } from '../agents/use-agent-list-row-actions'
import { useOpenMobileAutomations } from '../automations/use-open-mobile-automations'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import {
  useDisconnectHostClient,
  useForgetHostClient
} from '../transport/connection/host-client-hooks'
import { hostEndpointLabel } from '../transport/hosts/host-endpoint-label'
import { resolveHomeHostConnectionState } from '../transport/hosts/home-host-auto-connect'
import { removeHostAndCloseClient } from '../host-catalog/host-removal-lifecycle'
import { loadHostCatalog, rereadHostCatalog } from '../host-catalog/host-store'
import { canRemove, type HomeComputer } from '../account/computers/account-computers'
import { useOpenMobileHostEdit } from '../host-screen/identity/use-open-mobile-host-edit'
import { mobileConnectionPathLabel } from '../transport/connection/mobile-connection-path-label'
import { newWorkspaceOverlayHref } from '../new-workspace/new-workspace-overlay-route'
import { openPairingWithCode } from '../pairing/open-pairing-with-code'
import { useMobileHomeData } from './use-mobile-home-data'
import {
  usePhoneComputersState,
  useRemoveQuestion
} from '../account/computers/use-account-computers'
import { useHomeReconnect, useSheetHost } from './use-home-computer-actions'
import { useHomeSparePage } from './use-home-spare-page'
import { HOME_TABS, type HomeTabId } from './tabs/home-tabs'
import { MobileHomeActivityTab } from './tabs/MobileHomeActivityTab'
import { useHomeActivityHost } from './tabs/use-home-activity-host'
import { MobileHomeAgentsTab } from './tabs/MobileHomeAgentsTab'
import { useHomeTabs } from './tabs/use-home-tabs'
import {
  MobileHomeAutomationsTab,
  type HomeAutomationTarget
} from './tabs/MobileHomeAutomationsTab'
import { MobileHomeBotsTab } from './tabs/MobileHomeBotsTab'
import { HomeNewBotSheet } from './bots/HomeNewBotSheet'
import { homeNewBotComputers, type HomeBotRow } from './bots/home-bot-rows'
import { openListedBotGroup } from '../bots/listed-bot-group'
import { holdsStoredBotHomeChat } from '../bots/chats/stored-bot-home-chat'
import { BotOpeningToast } from './bots/BotOpeningToast'
import { HomeSentTray } from './HomeSentTray'
import { botLinkPublishGeneration, subscribeToPendingBotLink } from '../bots/links/pending-bot-link'
import { useOpenBotHome } from '../bots/chats/use-open-bot-home'
import { MobileHomeFab } from './tabs/MobileHomeFab'
import { MobileHomeFeedTab } from './tabs/MobileHomeFeedTab'
import { MobileHomeNavigation } from './tabs/MobileHomeNavigation'
import { HomeTabBarUnderKeyboard, HomeTabPane } from './tabs/MobileHomeTabBar'
import { MobileHomeUsageTab } from './tabs/MobileHomeUsageTab'
import { AnnouncingHome } from '../whats-new/AnnouncingHome'
import { MobileHomeWorkspacesTab } from './tabs/MobileHomeWorkspacesTab'

// Floating button height (56), gap above the tab bar, hitSlop (6), and breathing room for trailing controls.
const FAB_CLEARANCE = 56 + spacing.lg + 6 + spacing.md

const SEARCH_BAR_TABS: ReadonlySet<HomeTabId> = new Set(['feed', 'agents', 'workspaces', 'bots'])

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
  const { tab, visitedTabs, selectTab: switchTab } = useHomeTabs()
  const data = useMobileHomeData({ readAllBotAsks: tab === 'bots' })
  const signInFirst = startsWithSignIn(usePhoneAccountState())
  // A list that could not be read is empty too, but not proof that nothing is paired.
  const atStart = signInFirst && data.hostCatalogAuthoritative && data.hostCatalog.length === 0
  const { sortedHosts } = data
  useHomeSparePage(data.hostCatalogLoaded ? sortedHosts.map((host) => host.id) : [])
  const insets = useSafeAreaInsets()
  const openMobileHostEdit = useOpenMobileHostEdit()
  const openMobileAutomations = useOpenMobileAutomations()
  const openMobileAccounts = useOpenMobileAccounts()
  const disconnectHostClient = useDisconnectHostClient()
  const forgetHostClient = useForgetHostClient()
  const queryClient = useQueryClient()
  const reconnectHost = useHomeReconnect(sortedHosts)
  const [actionTarget, setActionTarget] = useSheetHost(sortedHosts)
  const account = usePhoneComputersState()
  const [confirmRemove, setConfirmRemove] = useRemoveQuestion()
  const [automationTarget, setAutomationTarget] = useState<HomeAutomationTarget | null>(null)
  const [newBotOpen, setNewBotOpen] = useState(false)
  const openBotHome = useOpenBotHome({ standalone: true })
  const [tabBarHeight, setTabBarHeight] = useState(0)
  const [agentsBarHeight, setAgentsBarHeight] = useState(0)
  const [workspacesBarHeight, setWorkspacesBarHeight] = useState(0)
  const [botsBarHeight, setBotsBarHeight] = useState(0)
  const [botsSubViewOpen, setBotsSubViewOpen] = useState(false)
  const [feedBarHeight, setFeedBarHeight] = useState(0)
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
    feed: data.hostCatalog.length ? feedBarHeight : 0,
    agents: agentsBarHeight,
    workspaces: workspacesBarHeight,
    bots: botsBarHeight,
    activity: ACTIVITY_UNREAD_TOGGLE_HEIGHT + spacing.lg,
    automations: automationsHasFab ? FAB_CLEARANCE : 0
  }
  const bottomCovered = tabBarHeight + (barHeights[tab] ?? 0)
  // The pill floats over whatever screen is on top, so only a focused Home asks it to clear Home's bars.
  useMobileDictationClearance(focused && !atStart ? bottomCovered : 0)
  // Leaving Threads while one reopens is a choice to be elsewhere.
  const agentActions = useAgentListRowActions(data, focused && tab === 'agents')
  useShowPutAside(focused, agentActions.showPutAside)

  // Android Back from another tab returns to Feed before it leaves the app.
  useBackClaim(
    focused && !atStart && (openingBot || (tab !== 'feed' && !(tab === 'bots' && botsSubViewOpen)))
      ? () => {
          if (openingBot) {
            cancelBot()
          } else {
            selectTab('feed')
          }
          return true
        }
      : null,
    'screen-guard'
  )

  // Stable handlers keep the memoized Feed sections and desktop rows from redrawing on every Home update.
  const { router, setHostCatalog, bots, allClients } = data
  const seeAllAgents = useCallback(() => selectTab('agents'), [selectTab])
  const seeAllBots = useCallback(() => selectTab('bots'), [selectTab])
  const activityTab = useHomeActivityHost(useCallback(() => selectTab('activity'), [selectTab]))
  const openHost = useCallback(
    (host: HomeComputer) => {
      const missing = host.credentialStatus === 'missing'
      if (host.unopened || (missing && host.openedBy)) {
        router.push({
          pathname: '/open-computer',
          params: { key: host.publicKeyB64, ...(missing ? { renew: '1' } : {}) }
        })
      } else if (missing) {
        router.push('/pair-scan')
      } else if (host.credentialStatus === 'temporarily-unavailable') {
        void rereadHostCatalog()
          .then(setHostCatalog)
          .catch(() =>
            Alert.alert(
              t('home.screen.pairingCheckFailed', 'Could not check pairing'),
              t('home.screen.tryAgain', 'Please try again.')
            )
          )
      } else {
        router.push(`/h/${host.id}`)
      }
    },
    [router, setHostCatalog, t]
  )

  const openHostActions = useCallback(
    (host: HomeComputer) => {
      triggerMediumImpact()
      if (host.profile) {
        setActionTarget(host.profile)
      } else {
        setConfirmRemove(host)
      }
    },
    [setActionTarget, setConfirmRemove]
  )

  async function handleRemove(): Promise<void> {
    if (!confirmRemove) {
      return
    }
    const host = confirmRemove
    try {
      await removeHostAndCloseClient(host.id, forgetHostClient, queryClient)
      setConfirmRemove(null)
      data.setHostCatalog(await loadHostCatalog())
    } catch {
      setConfirmRemove(host)
      triggerError()
      Alert.alert(
        t('home.screen.removeComputerFailed', 'Couldn’t remove computer'),
        t('home.screen.tryAgain', 'Please try again.')
      )
    }
  }

  const pairDesktop = useCallback(() => router.push('/pair-scan'), [router])
  const pastePairingCode = useCallback(
    (code: string) => {
      openPairingWithCode(code, router)
    },
    [router]
  )
  const openSettings = useCallback(() => router.push('/settings'), [router])
  const openBot = useCallback(
    async (row: HomeBotRow, paneKey?: string) => {
      const tap = ++botTap.current
      setOpeningBot(false)
      if (row.kind === 'shared') {
        // A shared agent opens while its owner's computer is away: its page says so.
        router.push(
          `/h/${encodeURIComponent(row.pairedHostId)}/shared/${encodeURIComponent(row.environmentId)}?name=${encodeURIComponent(row.title)}`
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
        openListedBotGroup(queryClient, router, row)
      }
    },
    [openBotHome, queryClient, router, t]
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
  const actionTargetPath = actionTarget ? data.hostConnections[actionTarget.id]?.path : undefined
  const actionTargetConnected =
    actionTarget != null && data.hostStates[actionTarget.id] === 'connected'

  const newWorkspace = () =>
    data.router.push(newWorkspaceOverlayHref(data.connectedHosts.map((host) => host.id)))
  const automationsBottomInset = spacing.xl + (automationsHasFab ? FAB_CLEARANCE : 0)

  if (atStart) {
    return <AccountStartScreen />
  }

  return (
    // Agent rows swipe; no gesture root sits above Home.
    <AnnouncingHome data={data} focused={focused} onOpenTab={selectTab}>
      <SafeAreaView style={styles.container} edges={['top']}>
        <View style={styles.fill}>
          {HOME_TABS.map((id) =>
            visitedTabs.has(id) ? (
              <HomeTabPane key={id} visible={id === tab} spinnerActive={focused && id === tab}>
                {id === 'feed' ? (
                  <MobileHomeFeedTab
                    data={data}
                    bottomInset={spacing.xl}
                    agentHandlers={agentActions.handlers}
                    onSeeAllAgents={seeAllAgents}
                    onOpenBot={openBot}
                    onSeeAllBots={seeAllBots}
                    onSeeAllAsks={activityTab.seeAllAsks}
                    onOpenHost={openHost}
                    onOpenHostActions={openHostActions}
                    onRemoveHost={setConfirmRemove}
                    onPairDesktop={pairDesktop}
                    onPastePairingCode={pastePairingCode}
                    onOpenSettings={openSettings}
                    onNewWorkspace={data.connectedHosts.length > 0 ? newWorkspace : undefined}
                    onNewBot={canCreateBot ? openNewBot : undefined}
                    barHeight={feedBarHeight}
                    onBarHeightChange={setFeedBarHeight}
                    active={focused && id === tab}
                  />
                ) : id === 'bots' ? (
                  <MobileHomeBotsTab
                    onCancelOpening={id === tab && !agentActions.message ? cancelOpening : null}
                    data={data}
                    bottomInset={spacing.xl}
                    active={id === tab}
                    screenFocused={focused}
                    onSubViewOpenChange={setBotsSubViewOpen}
                    onBarHeightChange={setBotsBarHeight}
                    onPairDesktop={pairDesktop}
                    onReconnect={reconnectHost}
                    onOpenFeed={() => selectTab('feed')}
                    canCreateBot={canCreateBot}
                    onNewBot={openNewBot}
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
                    pickedHost={activityTab.hostId}
                    onPickHost={activityTab.setHostId}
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
              agentsBadge={data.agentsNeedingYou.length}
              botsBadge={data.botAsks}
              activityBadge={data.activityNeedsYou}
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
        <ActionSheetModal
          visible={actionTarget != null}
          title={actionTarget?.name}
          message={
            actionTarget
              ? [
                  [
                    ...new Set([
                      actionTargetConnected && actionTargetPath
                        ? mobileConnectionPathLabel(actionTargetPath, t)
                        : null,
                      hostEndpointLabel(actionTarget, t)
                    ])
                  ]
                    .filter(Boolean)
                    .join(' · '),
                  // The why behind a row's "same Wi-Fi only".
                  actionTarget.relay
                    ? null
                    : t(
                        'home.screen.sameNetworkOnly',
                        'Connects on the same Wi-Fi or Tailscale. To connect from anywhere, sign in to Orca on your computer and pair again.'
                      )
                ]
                  .filter(Boolean)
                  .join('\n')
              : undefined
          }
          actions={getHostListActionSheetActions({
            host: actionTarget,
            state: actionTarget
              ? resolveHomeHostConnectionState(
                  actionTarget.id,
                  data.hostStates[actionTarget.id],
                  data.autoConnectHostIds
                )
              : 'disconnected',
            hasEverConnected: actionTarget
              ? (data.hostLastConnected[actionTarget.id] ?? null) != null
              : false,
            onDismiss: () => setActionTarget(null),
            onReconnect: (hostId) => void reconnectHost?.(hostId),
            onDisconnect: disconnectHostClient,
            onDiagnostics: (hostId) =>
              data.router.push({ pathname: '/connection-log', params: { hostId } }),
            onEdit: openMobileHostEdit,
            onRemove:
              actionTarget && canRemove(actionTarget, account)
                ? (host) => setConfirmRemove(host)
                : undefined,
            t
          })}
          onClose={() => setActionTarget(null)}
        />
        <ConfirmModal
          visible={confirmRemove != null}
          title={t('home.screen.removeComputerTitle', 'Remove computer')}
          message={t(
            'home.screen.removeComputerMessage',
            'Remove “{{name}}”? You can pair it again later.',
            {
              name: confirmRemove?.name
            }
          )}
          confirmLabel={t('common.remove', 'Remove')}
          destructive
          onConfirm={() => void handleRemove()}
          onCancel={() => setConfirmRemove(null)}
        />
      </SafeAreaView>
      <HomeSentTray
        bottomInset={bottomCovered}
        overSearchBar={SEARCH_BAR_TABS.has(tab) && (barHeights[tab] ?? 0) > 0}
      >
        {(toastInset) => (
          <BotOpeningToast
            {...agentActions.toast}
            onCancel={tab === 'bots' ? null : cancelOpening}
            bottomInset={toastInset}
          />
        )}
      </HomeSentTray>
    </AnnouncingHome>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Settings' grouped grey, so Home's white groups read in light.
  container: { flex: 1, backgroundColor: colors.groupedPage },
  fill: { flex: 1 }
}))

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Alert, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useHasBeside } from '../navigation/open-beside'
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
import { useOfferNewTask } from './new-task-offer'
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
import { homeNewBotComputers } from './bots/home-bot-rows'
import { useHomeBotOpening } from './bots/use-home-bot-opening'
import { BotOpeningToast } from './bots/BotOpeningToast'
import { HomeSentTray } from './HomeSentTray'
import { MobileHomeFab } from './tabs/MobileHomeFab'
import { MobileHomeFeedTab } from './tabs/MobileHomeFeedTab'
import { MobileHomeNavigation } from './tabs/MobileHomeNavigation'
import { useHomeBottomCover } from './use-home-bottom-cover'
import { HomeTabPane } from './tabs/MobileHomeTabBar'
import { AboveTabBar } from '../components/nav-bar/above-tab-bar'
import { MobileHomeUsageTab } from './tabs/MobileHomeUsageTab'
import { UsageWidgetSync } from './usage-widget/UsageWidgetSync'
import { AnnouncingHome } from '../whats-new/AnnouncingHome'
import { MobileHomeWorkspacesTab } from './tabs/MobileHomeWorkspacesTab'

const SEARCH_BAR_TABS: ReadonlySet<HomeTabId> = new Set(['feed', 'agents', 'workspaces', 'bots'])

export function MobileHomeScreen() {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { tab, visitedTabs, selectTab: switchTab, secondTaps, usageRefresh } = useHomeTabs()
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
  const [botsSubViewOpen, setBotsSubViewOpen] = useState(false)
  const { openBot, openingBot, cancelBot, focused } = useHomeBotOpening(
    data.router,
    data.botsList.onDemandHosts
  )
  const cancelOpening = openingBot ? cancelBot : null
  const selectTab = useCallback(
    (next: HomeTabId) => {
      cancelBot()
      switchTab(next)
    },
    [cancelBot, switchTab]
  )
  // The usage widget switches tabs without selectTab, and its tap is another choice too.
  useEffect(cancelBot, [cancelBot, usageRefresh])
  const automationsHasFab =
    automationTarget != null && data.hostStates[automationTarget.hostId] === 'connected'
  const cover = useHomeBottomCover({
    tab,
    feedSearches: data.hostCatalog.length > 0,
    automationsHasFab,
    bottomInset: insets.bottom
  })
  // The pill floats over whatever screen is on top, so only a focused Home asks it to clear Home's bars.
  useMobileDictationClearance(focused && !atStart ? cover.covered : 0)
  // Leaving Threads while one reopens is a choice to be elsewhere.
  const agentActions = useAgentListRowActions(data, focused && tab === 'agents')
  useShowPutAside(focused, agentActions.showPutAside)

  const hasBeside = useHasBeside()
  // Android Back from another tab returns to Feed before it leaves the app.
  useBackClaim(
    focused &&
      !atStart &&
      !hasBeside &&
      (openingBot || (tab !== 'feed' && !(tab === 'bots' && botsSubViewOpen)))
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
    data.router.push(
      newWorkspaceOverlayHref(
        data.connectedHosts.map((host) => host.id),
        { resume: data.sortedHostCatalog.length > 1 }
      )
    )

  useOfferNewTask(
    data.connectedHosts.length > 0 ? newWorkspace : null,
    // Only when every computer has said so.
    !data.activePending &&
      data.connectedHosts.every(({ id }) => data.answers.answering.has(id)) &&
      !data.needsYou.loading &&
      data.bots.firstListed &&
      data.bots.unavailable.length === 0 &&
      // A kept copy, of a computer away or still answering, says nothing of what waits.
      !data.bots.awaiting &&
      data.bots.computers.every(({ mode }) => mode === 'live') &&
      !data.answers.refused &&
      data.needsYou.asks.length + data.needsYou.awayAsks.length + data.needsYou.unfetchedAsks === 0
  )

  if (atStart) {
    return (
      <>
        {/* Clears the widget once the last desktop is removed. */}
        <UsageWidgetSync data={data} />
        <AccountStartScreen />
      </>
    )
  }

  return (
    // Agent rows swipe; no gesture root sits above Home.
    <AnnouncingHome data={data} focused={focused} onOpenTab={selectTab}>
      <UsageWidgetSync data={data} />
      <SafeAreaView style={styles.container} edges={['top']}>
        <AboveTabBar height={cover.tabBar} focused={focused}>
          {HOME_TABS.map((id) =>
            visitedTabs.has(id) ? (
              <HomeTabPane
                key={id}
                visible={id === tab}
                spinnerActive={focused && id === tab}
                secondTaps={secondTaps.get(id) ?? null}
              >
                {id === 'feed' ? (
                  <MobileHomeFeedTab
                    data={data}
                    bottomInset={cover.belowLists}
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
                    barHeight={cover.feedBar}
                    onBarHeightChange={cover.setFeedBar}
                    active={focused && id === tab}
                  />
                ) : id === 'bots' ? (
                  <MobileHomeBotsTab
                    onCancelOpening={id === tab && !agentActions.message ? cancelOpening : null}
                    data={data}
                    bottomInset={cover.belowLists}
                    active={id === tab}
                    screenFocused={focused}
                    onSubViewOpenChange={setBotsSubViewOpen}
                    onBarHeightChange={cover.setBotsBar}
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
                    onBarHeightChange={cover.setAgentsBar}
                    onNewWorkspace={data.connectedHosts.length > 0 ? newWorkspace : undefined}
                  />
                ) : id === 'workspaces' ? (
                  <MobileHomeWorkspacesTab
                    data={data}
                    active={id === tab}
                    onBarHeightChange={cover.setWorkspacesBar}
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
                    bottomInset={cover.belowLists}
                    refreshRequest={usageRefresh}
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
                    bottomInset={cover.belowAutomations}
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
            bottom={cover.tabBar + spacing.lg}
            onPress={() =>
              automationsHasFab &&
              openMobileAutomations(automationTarget.hostId, {
                create: true,
                server: automationTarget.server
              })
            }
          />
        </AboveTabBar>
        <View
          style={styles.floatingBar}
          pointerEvents="box-none"
          onLayout={({ nativeEvent: { layout } }) => {
            // A hidden Home has no width either, and its lists keep their room; tabs on the side leave none.
            if (layout.width > 0) {
              cover.setTabBar(layout.height)
            }
          }}
        >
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
            onReconnect: (hostId) => void reconnectHost(hostId),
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
        bottomInset={cover.covered}
        overSearchBar={SEARCH_BAR_TABS.has(tab) && cover.ownBar > 0}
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
  // Lists run on under it, so the glass has something to show.
  floatingBar: { position: 'absolute', left: 0, right: 0, bottom: 0 }
}))

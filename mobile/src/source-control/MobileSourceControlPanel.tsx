import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { noteUserOpen } from '../query/user-open-intent'
import { gitHistoryOpenKey } from './history/mobile-git-history'
import { useHostConnectionInputs } from '../transport/connection/client-context-connection-metrics'
import { View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { MobileLoadErrorState, MobileStateView } from '../components/feedback/MobileStateView'
import { RouteOfflineBanner } from '../components/host-connection/RouteOfflineBanner'
import { MobileOfflineState } from '../components/host-connection/MobileOfflineState'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import { connectionRetryAction } from '../transport/connection/connection-retry-action'
import { useMobileSourceControlState } from './use-mobile-source-control-state'
import { useMobileSourceControlRefresh } from './panel/use-mobile-source-control-refresh'
import { useMobileSourceControlActionSheet } from './workflows/use-mobile-source-control-action-sheet'
import { MobileSourceControlHeader } from './panel/MobileSourceControlHeader'
import { MobileSourceControlContent } from './changes/MobileSourceControlContent'
import { useChangesReadAhead } from './changes/use-changes-read-ahead'
import {
  buildMobileSourceControlPrimaryAction,
  resolveMobileSourceControlReviewInputs
} from './workflows/mobile-source-control-primary-action'
import { MobileSourceControlModals } from './panel/MobileSourceControlModals'
import { useMobileSourceControlChangesMenu } from './panel/use-mobile-source-control-changes-menu'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { MobileSourceControlHubCommitsPage } from './panel/MobileSourceControlHubCommitsPage'
import { MobileSourceControlNextStepBar } from './panel/MobileSourceControlNextStepBar'
import { useMobileSourceControlNextStep } from './panel/use-mobile-source-control-next-step'
import { OptionPager } from '../components/bottom-drawer/BottomDrawer'
import { useSourceControlHubNavigation } from './panel/use-source-control-hub-navigation'
import { stylesSheet } from './mobile-source-control-styles'
import { hubStylesSheet } from './panel/mobile-source-control-hub-styles'
import {
  SOURCE_CONTROL_HUB_TABS,
  sourceControlHubTabLabel,
  type SourceControlHubRouteTab
} from './panel/mobile-source-control-hub-tab'
import { groupMobileSourceControlMenu } from './workflows/mobile-source-control-actions'
import { useMobilePrSidebarController } from './review/pull-request/use-mobile-pr-sidebar-controller'
import { MobilePrTabBody } from './review/pull-request/MobilePRSidebar'
import { MobilePrTabSheets } from './review/pull-request/MobilePrTabSheets'
import { PrTabScreenView } from './review/pull-request/PrTabScreenView'
import {
  useMobileSourceControlPrTab,
  type MobilePrTabOpeners
} from './panel/use-mobile-source-control-pr-tab'
import { openExternalLink as openMobilePrUrl } from '../platform/external-links/external-link'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { LoadedContent } from '../components/motion/LoadedContent'

export type MobileSourceControlPanelProps = {
  hostId: string
  worktreeId: string
  name?: string
  embedded?: boolean
  initialTab?: SourceControlHubRouteTab
  /** Back for a hub shown over another screen in place; a route's Back pops it. */
  backInPlace?: { onPress: () => void; label: string }
  onRequestClose?: () => void
}

export function MobileSourceControlPanel({
  hostId,
  worktreeId,
  name = '',
  embedded = false,
  initialTab = 'changes',
  backInPlace,
  onRequestClose
}: MobileSourceControlPanelProps) {
  const styles = useThemedStyles(stylesSheet)
  const hubStyles = useThemedStyles(hubStylesSheet)
  const t = useMobileTranslation()
  const colorScheme = useMobileColorScheme()
  const {
    screens: hubScreens,
    activeTab,
    visitedTabs,
    selectTab
  } = useSourceControlHubNavigation(initialTab)
  const [barHeight, setBarHeight] = useState(0)
  const openHubScreen = hubScreens.open
  const openCommitsScreen = useCallback(() => {
    noteUserOpen(gitHistoryOpenKey(worktreeId))
    openHubScreen('commits')
  }, [openHubScreen, worktreeId])
  // The PR tab owns the Create PR and Merge sheets; the bar and Changes reach them through this.
  const prOpeners = useRef<MobilePrTabOpeners>({ createPr: () => {}, merge: () => {} })
  const openCreatePr = useCallback(() => prOpeners.current.createPr(), [])
  const openMergeSheet = useCallback(() => prOpeners.current.merge(), [])

  const state = useMobileSourceControlState({
    hostId,
    worktreeId,
    name,
    onOpenHistory: openCommitsScreen,
    onCreatePr: openCreatePr
  })
  const {
    client,
    connState,
    forceReconnect,
    insets,
    router,
    setRootRef,
    worktreeLabel,
    screenState,
    busyAction,
    loadStatus,
    status,
    branchCompareResult
  } = state
  const ioBusy = busyAction !== null
  const ready = screenState.kind === 'ready'

  // Retain branch/head through status unloads so the PR controller does not reset to a cold start.
  const lastPrBranchRef = useRef<string | null>(null)
  const lastPrHeadRef = useRef<string | null>(null)
  useEffect(() => {
    lastPrBranchRef.current = null
    lastPrHeadRef.current = null
  }, [worktreeId])
  const statusBranch = status?.branch ?? null
  const statusHead = status?.head ?? branchCompareResult?.summary.headOid ?? null
  // Update fallback identity after commit; discarded concurrent renders must not change it.
  useEffect(() => {
    if (statusBranch) {
      lastPrBranchRef.current = statusBranch
    }
    if (statusHead) {
      lastPrHeadRef.current = statusHead
    }
  }, [statusBranch, statusHead])
  const prBranch = status ? statusBranch : lastPrBranchRef.current
  const prHeadSha = statusHead ?? lastPrHeadRef.current
  const changesOnScreen = ready && activeTab === 'changes' && !hubScreens.page
  useChangesReadAhead({ hostId, worktreeId, head: statusHead, state, onScreen: changesOnScreen })
  const prController = useMobilePrSidebarController({
    hostId,
    client,
    connState,
    worktreeId,
    branch: prBranch,
    headSha: prHeadSha,
    // Read as soon as a PR is known, so its tab opens whole; cached until the PR changes.
    readsAll: true
  })
  const prSidebarState = prController.prSidebarState
  const review = useMemo(
    () => resolveMobileSourceControlReviewInputs(prSidebarState),
    [prSidebarState]
  )
  const { primaryActionArgs, heldUpstreamStatus, heldUpstreamPending } = state
  const actionSheetActions = useMobileSourceControlActionSheet(state, review)
  // The menu closes on a pick; the bar and the rows show the action's progress.
  const gitMenu = useMemo(
    () =>
      groupMobileSourceControlMenu(
        actionSheetActions.map((action) => ({
          ...action,
          id: action.id ?? '',
          skipAutoClose: false
        }))
      ),
    [actionSheetActions]
  )
  const primaryAction = useMemo(
    () =>
      buildMobileSourceControlPrimaryAction(
        { ...primaryActionArgs, heldUpstreamStatus, heldUpstreamPending, review },
        t
      ),
    [heldUpstreamPending, heldUpstreamStatus, primaryActionArgs, review, t]
  )
  const isHostedRepo = prController.prSidebarIsSupportedRepo
  const prSidebarKind = prController.prSidebarState.kind
  // Keep the push effect stable when the PR read changes with headSha.
  const rereadPrAfterPush = useEffectEvent((includeDetails: boolean) => {
    if (prController.prSidebarProvider === 'gitlab') {
      void prController.rereadPRSlices([
        'summary',
        'checks',
        ...(includeDetails ? ['details' as const] : [])
      ])
      return
    }
    void prController.refetchPRSidebar({ includeDetails })
  })

  // A push leaves HEAD where it was, so reread the PR once it lands: its checks moved to the pushed head.
  const aheadOfUpstream = status?.upstreamStatus?.ahead ?? 0
  const lastAheadRef = useRef(aheadOfUpstream)
  useEffect(() => {
    const pushed = lastAheadRef.current > 0 && aheadOfUpstream === 0
    lastAheadRef.current = aheadOfUpstream
    if (pushed && isHostedRepo && prBranch && prSidebarKind === 'ready') {
      rereadPrAfterPush(activeTab === 'pr')
    }
  }, [aheadOfUpstream, activeTab, isHostedRepo, prBranch, prSidebarKind])

  const nextStep = useMobileSourceControlNextStep({
    hostId,
    worktreeId,
    state,
    primaryAction,
    review,
    prState: prController.prSidebarState,
    reviewsSupported: isHostedRepo && prBranch !== null,
    rereadPr: prController.rereadPRSlices,
    prBranch,
    showWorkflowErrors: activeTab !== 'changes',
    onMerge: openMergeSheet
  })

  const barInset =
    nextStep.view.kind === 'hidden' && !nextStep.notice
      ? insets.bottom
      : Math.max(barHeight, insets.bottom)

  const onRefresh = useMobileSourceControlRefresh({
    loadStatus,
    prController,
    includeDetails: activeTab === 'pr'
  })
  // Changes: the git actions that apply, then Refresh, then Force push and Abort last and red.
  const {
    groups: changesMenuGroups,
    abortConfirm,
    aiReviewSheet
  } = useMobileSourceControlChangesMenu({
    gitMenu,
    busyAction,
    conflictOperation: state.status?.conflictOperation,
    onRefresh,
    abortConflictOperation: state.abortConflictOperation,
    aiReview: {
      client,
      worktreeId,
      branchBaseRef: branchCompareResult?.summary.baseRef ?? null
    }
  })
  const hostConnection = useHostConnectionInputs(hostId)
  const { prTab, prMenuGroups, branchCompare } = useMobileSourceControlPrTab({
    state,
    activeTab,
    hubPage: hubScreens.page,
    hostId,
    worktreeId,
    prController,
    prBranch,
    prHeadSha,
    ready,
    selectTab,
    onRefresh,
    openersRef: prOpeners,
    openScreen: openHubScreen,
    hostConnection,
    shared: nextStep
  })

  // Embedded close dismisses the dock; route Back pops. The dock column owns safe-area chrome.
  const onBack = () => router.back()
  const onClose = onRequestClose ?? (() => router.back())
  const prWebUrl =
    activeTab === 'pr' &&
    prController.prSidebarState.kind === 'ready' &&
    prController.prSidebarState.data.pr.url
      ? prController.prSidebarState.data.pr.url
      : null
  const prWebNumber =
    prController.prSidebarState.kind === 'ready' ? prController.prSidebarState.data.pr.number : null
  // The PR tab is a grouped page: grey under its white groups in light, as Settings and Tasks are.
  const prGrouped = activeTab === 'pr'
  // On light grey the switch takes a sheet's white track; dark's grouped page is the screen's own black.
  const switchOnGrey = prGrouped && colorScheme === 'light'
  const header = (
    <MobileSourceControlHeader
      grouped={prGrouped}
      embedded={embedded}
      worktreeLabel={worktreeLabel}
      ioBusy={ioBusy}
      // Only Changes reads through the query layer so far; the PR tab keeps its own loading UI.
      refreshing={activeTab === 'changes' && state.refreshing}
      onBack={onBack}
      backInPlace={backInPlace}
      onClose={onClose}
      onRefresh={onRefresh}
      menuGroups={
        activeTab === 'pr'
          ? prMenuGroups
          : activeTab === 'changes' && ready
            ? changesMenuGroups
            : null
      }
      onOpenPrWeb={prWebUrl ? () => openMobilePrUrl(prWebUrl) : undefined}
      prNumber={prWebNumber}
      accessory={
        <MobileSegmentedControl
          segments={SOURCE_CONTROL_HUB_TABS.map((tab) => ({
            value: tab,
            label: sourceControlHubTabLabel(tab, t, prController.prSidebarProvider)
          }))}
          selected={activeTab}
          onSelect={selectTab}
          fill
          tabs
          onSheet={switchOnGrey}
          style={[hubStyles.segments, switchOnGrey && hubStyles.segmentsOnGrey]}
        />
      }
    />
  )

  // Revive parked reconnect loops; loadStatus reruns after connection.
  const statusRetry = connectionRetryAction({
    hostId,
    needsReconnect: connState !== 'connected',
    forceReconnect,
    reload: () => void loadStatus()
  })
  const statusGate =
    screenState.kind === 'loading' ? (
      <MobileStateView
        loading
        title={
          activeTab !== 'pr'
            ? t('sourceControl.panel.loading', 'Loading changes…')
            : prController.prSidebarProvider === 'gitlab'
              ? t('components.prSidebar.loadingMr', 'Loading merge request…')
              : t('components.prSidebar.loading', 'Loading pull request…')
        }
      />
    ) : screenState.kind === 'unavailable' ? (
      <HostUpdateNotice hostId={hostId} variant="screen" feature={screenState.message} />
    ) : screenState.kind === 'error' && connState !== 'connected' ? (
      <MobileOfflineState />
    ) : screenState.kind === 'error' ? (
      <MobileLoadErrorState error={screenState.message} onRetry={statusRetry} />
    ) : null

  const showChanges = ready && (activeTab === 'changes' || visitedTabs.has('changes'))
  // Unmount inactive PR content to release Mermaid WebViews and avoid comment rerenders per keystroke.
  const showPrBody = ready && activeTab === 'pr'

  const groupedPage = prGrouped && hubStyles.pageGrouped
  const hub = (
    <View style={[styles.container, groupedPage]}>
      {embedded ? (
        <View style={[styles.header, groupedPage]}>{header}</View>
      ) : (
        <SafeAreaView style={[styles.header, groupedPage]} edges={['top']}>
          {header}
        </SafeAreaView>
      )}
      <RouteOfflineBanner
        hasData={ready}
        // The pull request has reads of its own.
        asOf={activeTab === 'pr' ? null : state.rowsReadAt}
      />

      {showChanges ? (
        <LoadedContent
          style={activeTab === 'changes' ? hubStyles.tabBody : hubStyles.tabBodyHidden}
        >
          <MobileSourceControlContent
            state={state}
            stageAllInBar={nextStep.view.kind === 'composer' && primaryAction.kind === 'stage'}
            visible={activeTab === 'changes'}
            bottomInset={barInset}
            onOpenCommits={openCommitsScreen}
          />
        </LoadedContent>
      ) : activeTab === 'changes' ? (
        statusGate
      ) : null}

      {showPrBody ? (
        <View style={hubStyles.tabBody}>
          <MobilePrTabBody
            tab={prTab}
            onRetry={prController.retryPRSidebar}
            bottomInset={barInset}
            onOpenFiles={prTab.openFilesScreen}
            branchCompare={branchCompare}
            grouped
          />
        </View>
      ) : activeTab === 'pr' ? (
        statusGate
      ) : null}

      {ready ? (
        <MobileSourceControlNextStepBar
          view={nextStep.view}
          branch={prBranch}
          notice={nextStep.notice ?? prTab.unlinkError}
          agentNotice={nextStep.agentNotice}
          mergeConfirm={nextStep.mergeConfirm}
          composer={state}
          primaryAction={primaryAction}
          keyboardLift={state.keyboardLift}
          bottomInset={insets.bottom}
          onGroupedPage={activeTab === 'pr'}
          onHeightChange={setBarHeight}
        />
      ) : null}
    </View>
  )

  return (
    <View ref={setRootRef} style={styles.container}>
      <OptionPager
        fill
        pager={hubScreens}
        main={hub}
        page={
          hubScreens.page === 'commits' ? (
            <MobileSourceControlHubCommitsPage
              state={state}
              hostId={hostId}
              worktreeId={worktreeId}
              embedded={embedded}
              review={review}
              statusHead={statusHead}
              onBack={hubScreens.close}
            />
          ) : hubScreens.page ? (
            <PrTabScreenView
              screen={hubScreens.page}
              tab={prTab}
              onBack={hubScreens.close}
              bottomInset={insets.bottom}
              onOpenFile={(filePath) =>
                state.openDiffForFile({ kind: 'changes', filePath, area: 'branch' })
              }
              onPressInFile={(filePath) =>
                state.readDiffAhead({ kind: 'changes', filePath, area: 'branch' })
              }
            />
          ) : null
        }
      />
      <MobileSourceControlModals state={state} />
      {abortConfirm}
      {aiReviewSheet}
      <MobilePrTabSheets tab={prTab} />
    </View>
  )
}

import { useCallback, useLayoutEffect, useRef, type MutableRefObject } from 'react'
import type { HostConnectionInputs } from '../../transport/connection/client-context-connection-metrics'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { PrSidebarState } from '../review/pull-request/mobile-pr-sidebar-state'
import type { MobilePrSidebarController } from '../review/pull-request/use-mobile-pr-sidebar-controller'
import {
  useMobilePrTab,
  type MobilePrCreateSettled,
  type PrTabScreen
} from '../review/pull-request/use-mobile-pr-tab'
import { usePrTabMenuGroups } from '../review/pull-request/actions/use-pr-tab-menu'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'
import type { SourceControlHubTab } from './mobile-source-control-hub-tab'
import type { SourceControlHubScreen } from './use-source-control-hub-navigation'
import type { MobilePrActions } from '../review/pull-request/actions/use-mobile-pr-actions'
import type { MobilePrAiTriage } from '../review/agent-launch/use-mobile-pr-ai-triage'

/** The hub's way into the PR tab's sheets, filled once the tab exists. */
export type MobilePrTabOpeners = { createPr: () => void; merge: () => void }

type Args = {
  state: MobileSourceControlState
  activeTab: SourceControlHubTab
  /** The screen pushed over the hub, so Checks and Comments stay live while open. */
  hubPage: SourceControlHubScreen | null
  hostId: string
  worktreeId: string
  prController: MobilePrSidebarController
  prBranch: string | null
  prHeadSha: string | null
  ready: boolean
  selectTab: (tab: SourceControlHubTab) => void
  onRefresh: () => void
  /** The bar and Changes-tab Create PR entries reach the PR tab's sheets through this. */
  openersRef: MutableRefObject<MobilePrTabOpeners>
  /** Pushes Checks or Comments on the hub's pager. */
  openScreen: (screen: PrTabScreen) => void
  /** The next-step bar's actions engine and launcher, shared so the bar and the tab agree. */
  shared: { actions: MobilePrActions; triage: MobilePrAiTriage }
  hostConnection: HostConnectionInputs
}

// The hub's wiring of the PR tab: its state, Create PR follow-through, sheet openers and ⋯ menu.
export function useMobileSourceControlPrTab({
  state,
  activeTab,
  hubPage,
  hostId,
  worktreeId,
  prController,
  prBranch,
  prHeadSha,
  ready,
  selectTab,
  onRefresh,
  openersRef,
  openScreen,
  shared,
  hostConnection
}: Args) {
  const t = useMobileTranslation()
  const { client, connState, status, worktreeLabel, loadStatus, branchCompareResult } = state
  const isHostedRepo = prController.prSidebarIsSupportedRepo
  const provider = prController.prSidebarProvider
  const refetchPr = prController.refetchPRSidebar
  // Mid-probe false is still loading; do not flash unavailable. A known branch shows its PR without waiting for status.
  const prTabState: PrSidebarState = !prController.prSidebarRepoProbeLoaded
    ? { kind: 'loading' }
    : !isHostedRepo
      ? {
          kind: 'blocked',
          message:
            provider === 'bitbucket' || provider === 'azure-devops' || provider === 'gitea'
              ? t(
                  'pullRequest.prViewPanel.hostUnsupportedPanel',
                  'In-app review details are currently supported for GitHub and GitLab remotes. Create a review from Changes and open it in your browser.'
                )
              : t(
                  'pullRequest.prViewPanel.supportedRemoteRequired',
                  'This tab needs a GitHub or GitLab remote to show review details. For other supported hosts, create a review from Changes and open it in your browser.'
                )
        }
      : prBranch === null
        ? ready
          ? {
              kind: 'error',
              message: t('pullRequest.prViewPanel.branchUnavailable', 'Current branch unavailable.')
            }
          : { kind: 'loading' }
        : prController.prSidebarState
  const commitMessageRef = useRef(state.commitMessage)
  useLayoutEffect(() => {
    commitMessageRef.current = state.commitMessage
  })
  const {
    markCompareStale,
    setCommitMessage,
    setCreatedPrUrl,
    setCreatedPrWarning,
    cancelGenerateCommitMessage
  } = state
  const onCreateSettled = useCallback(
    ({ created, committed }: MobilePrCreateSettled) => {
      // The run may commit before push or create fails; the composer and Changes must catch up either way.
      if (committed) {
        setCommitMessage('')
      }
      // It can also push, which moves an upstream compared against and leaves HEAD.
      markCompareStale()
      void loadStatus({ force: true })
      if (!created) {
        return
      }
      // GitHub and GitLab have an in-app review tab; other providers keep today's Created notice with its Open link.
      if ((created.provider === 'github' || created.provider === 'gitlab') && isHostedRepo) {
        void refetchPr({ includeDetails: true })
        selectTab('pr')
        // "Created, but not refreshed" or "already open" still needs saying, with its link.
        if (!created.warning) {
          return
        }
      }
      setCreatedPrUrl(created.url)
      setCreatedPrWarning(created.warning)
    },
    [
      isHostedRepo,
      loadStatus,
      markCompareStale,
      refetchPr,
      selectTab,
      setCommitMessage,
      setCreatedPrUrl,
      setCreatedPrWarning
    ]
  )
  const prTab = useMobilePrTab({
    // Comments keep their threads fresh; the tab and Checks need only the PR and its checks.
    live:
      hubPage === 'comments'
        ? 'details'
        : hubPage === 'checks' || activeTab === 'pr'
          ? 'checks'
          : false,
    hostId,
    provider: provider === 'gitlab' ? 'gitlab' : 'github',
    state: prTabState,
    queries: prController.prQueries,
    refetch: refetchPr,
    rereadSlices: prController.rereadPRSlices,
    client,
    hostConnection,
    connState,
    worktreeId,
    gitBranch: prBranch,
    gitStatus: status,
    headSha: prHeadSha,
    workspaceLabel: worktreeLabel,
    shared,
    onOpenScreen: openScreen,
    commitsAhead: branchCompareResult?.summary.commitsAhead ?? null,
    readCommitMessage: () => commitMessageRef.current,
    beforeCreate: cancelGenerateCommitMessage,
    onCreateSettled
  })
  useLayoutEffect(() => {
    openersRef.current = { createPr: prTab.openCreatePrSheet, merge: prTab.openMergeSheet }
  })
  const prMenuGroups = usePrTabMenuGroups(prTab, onRefresh)

  const summary = branchCompareResult?.summary
  const branchCompare =
    summary?.status === 'ready'
      ? { commitsAhead: summary.commitsAhead, baseRef: summary.baseRef }
      : null
  return { prTab, prMenuGroups, branchCompare }
}

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { subscribeAppStoreKeys, useAppStoreKey } from '../../../use-app-store-keys'
import { useAppStore } from '../../../index'
import type { AppState } from '../../../types'
import {
  canShowRightSidebarForView,
  rightSidebarShowsPullRequestData
} from '../../../../components/right-sidebar/visibility/right-sidebar-visibility'
import { findWorktreeById, buildPRRefreshCandidate } from '../../../github/refresh/worktree-refresh'
import { getHostedReviewCacheKey } from '../hosted-review-cache-identity'
import { getVisibleHostedReviewWorkspaces } from './visible-hosted-review-refresh-targets'
import { dropBridgeWhileInactive, followActiveForBridgeRows } from './bridge-review-blur-pause'
import { shouldCoordinateVisibleGitHubReview } from './visible-hosted-review-refresh-ownership'
import { getPRRefreshRuntimeRepoTarget } from '../../../github/repositories/repository-routing'
import { reviewForegroundFreshnessMs } from '../../../../../../shared/source-control/hosted-review/review-refresh-policy'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { appStoreActions } from '@/store/actions'

function visibleReviewWorkspacesForState(state: AppState) {
  const ids = new Set(state.reviewVisibility.getState().cards)
  // The item page is in the right sidebar, which these views hide.
  if (canShowRightSidebarForView(state.activeView)) {
    for (const id of state.visibleItemPageReviewWorktreeIds ?? []) {
      ids.add(id)
    }
  }
  if (state.activeWorktreeId && rightSidebarShowsPullRequestData(state)) {
    ids.add(state.activeWorktreeId)
  }
  return [...getVisibleHostedReviewWorkspaces(state, { worktreeIds: [...ids] })].filter(
    ({ worktree }) => Boolean(worktree.branch)
  )
}

export function visibleReviewWorktreeIdsForState(state: AppState): string[] {
  // Main's coordinator polls these rows itself, so bridge rows leave the report while inactive.
  const workspaces = dropBridgeWhileInactive(visibleReviewWorkspacesForState(state))
  return [...new Set(workspaces.map(({ worktree }) => worktree.id))]
}

function reportIdentity(state: AppState): string {
  return JSON.stringify([
    state.activeWorktreeId,
    rightSidebarShowsPullRequestData(state),
    state.sshConnectedGeneration,
    state.prVisibleRefreshGeneration,
    visibleReviewWorkspacesForState(state).map(({ worktree, repo, candidate, selected }) => {
      const key = getHostedReviewCacheKey(
        candidate.repoPath,
        candidate.branch,
        state.settings,
        candidate.repoId,
        candidate.connectionId,
        candidate.executionHostId,
        true
      )
      return [
        worktree.id,
        selected,
        worktree.branch,
        worktree.head,
        worktree.linkedPR,
        worktree.linkedGitLabMR,
        worktree.linkedBitbucketPR,
        worktree.linkedAzureDevOpsPR,
        worktree.linkedGiteaPR,
        candidate.connectionState,
        candidate.executionHostId,
        candidate.cacheKey,
        repo.gitRemoteIdentity?.canonicalKey,
        Boolean(state.prCache[candidate.cacheKey]?.data),
        state.hostedReviewCache[key]?.data?.provider
      ]
    })
  ])
}

const REPORT_INPUT_KEYS = [
  'activeView',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'rightSidebarOpen',
  'rightSidebarTab',
  'rightSidebarSecondaryEffectiveTab',
  'visibleItemPageReviewWorktreeIds',
  'visibleWorkspaceHostIds',
  'workspaceHostScope',
  'repos',
  'worktreesByRepo',
  'detectedWorktreesByRepo',
  'wslHostStatuses',
  'settings',
  'sshConnectionStates',
  'sshConnectedGeneration',
  'prVisibleRefreshGeneration',
  'prCache',
  'hostedReviewCache'
] as const

type ReviewReportInputs = Pick<AppState, (typeof REPORT_INPUT_KEYS)[number]> & {
  cards: readonly string[]
}

export function createVisibleReviewReportIdentitySelector(): (state: AppState) => string {
  let previous: ReviewReportInputs | null = null
  let identity = ''
  return (state) => {
    const cachedInputs = previous
    const { cards } = state.reviewVisibility.getState()
    if (
      cachedInputs &&
      cachedInputs.cards === cards &&
      REPORT_INPUT_KEYS.every((key) => cachedInputs[key] === state[key])
    ) {
      return identity
    }
    // Keep only review inputs so terminal output and agent snapshots can be released.
    previous = {
      activeView: state.activeView,
      activeWorktreeId: state.activeWorktreeId,
      activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId,
      rightSidebarOpen: state.rightSidebarOpen,
      rightSidebarTab: state.rightSidebarTab,
      rightSidebarSecondaryEffectiveTab: state.rightSidebarSecondaryEffectiveTab,
      cards,
      visibleItemPageReviewWorktreeIds: state.visibleItemPageReviewWorktreeIds,
      visibleWorkspaceHostIds: state.visibleWorkspaceHostIds,
      workspaceHostScope: state.workspaceHostScope,
      repos: state.repos,
      worktreesByRepo: selectWorktreesByRepo(state),
      detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state),
      wslHostStatuses: state.wslHostStatuses,
      settings: state.settings,
      sshConnectionStates: state.sshConnectionStates,
      sshConnectedGeneration: state.sshConnectedGeneration,
      prVisibleRefreshGeneration: state.prVisibleRefreshGeneration,
      prCache: state.prCache,
      hostedReviewCache: state.hostedReviewCache
    }
    identity = reportIdentity(state)
    return identity
  }
}

export function refreshForegroundVisibleReview(state: AppState): void {
  const id = state.activeWorktreeId
  if (!id || !rightSidebarShowsPullRequestData(state)) {
    return
  }
  const worktree = findWorktreeById(state, id)
  const candidate = worktree && buildPRRefreshCandidate(state, worktree)
  if (
    !worktree ||
    !candidate ||
    !shouldCoordinateVisibleGitHubReview(state, worktree, candidate) ||
    getPRRefreshRuntimeRepoTarget(state, candidate)
  ) {
    return
  }
  // Window return is the user looking: a stretched cadence still reads data older than Default's.
  const interval = reviewForegroundFreshnessMs({
    state: candidate.cachedPRState,
    checksStatus: candidate.cachedChecksStatus,
    hasReview: candidate.cachedHasPR,
    selected: true
  })
  if (
    candidate.cachedFetchedAt == null ||
    Date.now() - candidate.cachedFetchedAt >= interval ||
    (candidate.currentHeadOid != null &&
      candidate.cachedHeadOid != null &&
      candidate.currentHeadOid !== candidate.cachedHeadOid)
  ) {
    state.enqueueGitHubPRRefresh(id, 'visible', 80)
  }
}

export function useVisibleReviewRefreshReporting(): void {
  const selectIdentity = useMemo(() => createVisibleReviewReportIdentitySelector(), [])
  const foregroundRef = useRef<string | null>(null)
  const visibility = useAppStoreKey('reviewVisibility')
  const subscribe = useCallback(
    (notify: () => void) => {
      const stopInputs = subscribeAppStoreKeys(REPORT_INPUT_KEYS, notify)
      const stopCards = visibility.subscribe((next, previous) => {
        if (next.cards !== previous.cards) {
          notify()
        }
      })
      return () => {
        stopCards()
        stopInputs()
      }
    },
    [visibility]
  )
  const identity = useSyncExternalStore(subscribe, () => selectIdentity(useAppStore.getState()))
  const report = appStoreActions.reportVisibleGitHubPRRefreshCandidates
  useEffect(() => {
    let mounted = true
    const update = (): void => {
      const state = useAppStore.getState()
      const foreground =
        document.visibilityState === 'visible' && rightSidebarShowsPullRequestData(state)
          ? state.activeWorktreeId
          : null
      const newlyForeground = foreground !== null && foregroundRef.current !== foreground
      if (foreground === null) {
        foregroundRef.current = null
      }
      void report(
        document.visibilityState === 'visible'
          ? visibleReviewWorktreeIdsForState(useAppStore.getState())
          : [],
        Date.now()
      ).then(() => {
        const current = useAppStore.getState()
        if (
          mounted &&
          newlyForeground &&
          foregroundRef.current !== foreground &&
          rightSidebarShowsPullRequestData(current) &&
          document.visibilityState === 'visible' &&
          current.activeWorktreeId === foreground
        ) {
          foregroundRef.current = foreground
          refreshForegroundVisibleReview(current)
        }
      })
    }
    update()
    document.addEventListener('visibilitychange', update)
    const stopFollowingActive = followActiveForBridgeRows(
      visibleReviewWorkspacesForState(useAppStore.getState()),
      update
    )
    return () => {
      mounted = false
      document.removeEventListener('visibilitychange', update)
      stopFollowingActive()
    }
  }, [identity, report])
  useEffect(
    () => () => {
      void report([], Date.now())
    },
    [report]
  )
}

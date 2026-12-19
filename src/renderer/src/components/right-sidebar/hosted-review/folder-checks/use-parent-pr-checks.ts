import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { selectWorkspaceLastActivityAt } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type {
  PRCheckDetail,
  PRCheckRunDetails
} from '../../../../../../shared/github/checks/check-types'
import type {
  ParentPrChecksProjection,
  ParentPrChecksRefreshOutcome,
  ParentPrChecksRow
} from './parent-pr-checks-row-types'
import {
  getParentPrChecksRefreshCandidates,
  runLimitedParentPrChecksRefreshes
} from './parent-pr-checks-refresh'
import { createParentPrChecksProjectionSelector } from './parent-pr-checks-projection-selector'

export type ParentPrChecksState = {
  projection: ParentPrChecksProjection
  expandedRowIds: ReadonlySet<string>
  isRefreshing: boolean
  toggleRowExpanded: (rowId: string) => void
  loadCheckDetails: (
    row: ParentPrChecksRow,
    check: PRCheckDetail
  ) => Promise<PRCheckRunDetails | null>
  refresh: () => void
}

/** Projects and refreshes the PR checks of the given worktrees; refreshes only while `active`. */
export function useParentPrChecks({
  worktrees,
  active
}: {
  worktrees: readonly Worktree[]
  active: boolean
}): ParentPrChecksState {
  const repos = useAppStoreKey('repos')
  const settings = useAppStoreKey('settings')
  const fetchHostedReviewForBranch = appStoreActions.fetchHostedReviewForBranch
  const fetchPRChecks = appStoreActions.fetchPRChecks
  const fetchPRCheckDetails = appStoreActions.fetchPRCheckDetails
  const [refreshOutcomes, setRefreshOutcomes] = useState<
    ReadonlyMap<string, ParentPrChecksRefreshOutcome>
  >(() => new Map())
  const [expandedRowIds, setExpandedRowIds] = useState<ReadonlySet<string>>(() => new Set())
  const [manualRefreshGeneration, setManualRefreshGeneration] = useState(0)
  const lastForcedManualRefreshGenerationRef = useRef(0)

  const projectionSelector = useMemo(
    () =>
      createParentPrChecksProjectionSelector({
        worktrees,
        repos,
        settings,
        refreshOutcomes
      }),
    [worktrees, repos, settings, refreshOutcomes]
  )
  const projection = useAppStoreFields(
    ['checksCache', 'hostedReviewCache', 'prCache'],
    projectionSelector
  )
  const refreshCandidates = useMemo(
    () => getParentPrChecksRefreshCandidates({ worktrees, repos }),
    [worktrees, repos]
  )
  const refreshCandidateSignature = useMemo(
    () =>
      refreshCandidates
        .map((candidate) =>
          [
            candidate.identity,
            candidate.repo.path,
            candidate.repo.connectionId ?? '',
            candidate.repo.executionHostId ?? ''
          ].join('|')
        )
        .sort()
        .join(';;'),
    [refreshCandidates]
  )
  const refreshCandidatesRef = useRef(refreshCandidates)

  useEffect(() => {
    refreshCandidatesRef.current = refreshCandidates
  }, [refreshCandidates])

  useEffect(() => {
    // Why at run time: the queue orders children by live activity, which the catalog row lags.
    const { worktreeActivityStamps } = useAppStore.getState()
    const candidates = refreshCandidatesRef.current.map((candidate) => {
      const lastActivityAt = selectWorkspaceLastActivityAt(
        worktreeActivityStamps,
        candidate.worktree
      )
      return lastActivityAt === candidate.worktree.lastActivityAt
        ? candidate
        : { ...candidate, worktree: { ...candidate.worktree, lastActivityAt } }
    })
    if (!active || worktrees.length === 0) {
      return
    }
    if (candidates.length === 0) {
      return
    }
    // Force only the manual generation; subsequent automatic refreshes must honor cache staleness.
    const forceRefresh = manualRefreshGeneration > lastForcedManualRefreshGenerationRef.current
    if (forceRefresh) {
      lastForcedManualRefreshGenerationRef.current = manualRefreshGeneration
    }
    let cancelled = false
    void runLimitedParentPrChecksRefreshes({
      candidates,
      concurrency: 3,
      force: forceRefresh,
      fetchHostedReviewForBranch,
      fetchPRChecks,
      onOutcome: (identity, outcome) => {
        if (cancelled) {
          return
        }
        setRefreshOutcomes((current) => new Map(current).set(identity, outcome))
      }
    })
    return () => {
      cancelled = true
    }
  }, [
    active,
    worktrees.length,
    fetchHostedReviewForBranch,
    fetchPRChecks,
    refreshCandidateSignature,
    manualRefreshGeneration
  ])

  const currentRefreshIdentities = useMemo(
    () => new Set(refreshCandidates.map((candidate) => candidate.identity)),
    [refreshCandidates]
  )
  const isRefreshing = [...refreshOutcomes.entries()].some(
    ([identity, outcome]) => currentRefreshIdentities.has(identity) && outcome.kind === 'loading'
  )

  useEffect(() => {
    const validRowIds = new Set(projection.rows.map((row) => row.id))
    setExpandedRowIds((current) => {
      const next = new Set([...current].filter((id) => validRowIds.has(id)))
      return next.size === current.size ? current : next
    })
  }, [projection.rows])

  const toggleRowExpanded = useCallback((rowId: string): void => {
    setExpandedRowIds((current) => {
      const next = new Set(current)
      if (next.has(rowId)) {
        next.delete(rowId)
      } else {
        next.add(rowId)
      }
      return next
    })
  }, [])

  const loadCheckDetails = useCallback(
    (row: ParentPrChecksRow, check: PRCheckDetail): Promise<PRCheckRunDetails | null> => {
      if (!row.repo) {
        return Promise.resolve(null)
      }
      return fetchPRCheckDetails(
        row.repo.path,
        {
          checkRunId: check.checkRunId,
          workflowRunId: check.workflowRunId,
          checkName: check.name,
          url: check.url,
          prRepo: row.githubRepository ?? null
        },
        { repoId: row.repo.id }
      )
    },
    [fetchPRCheckDetails]
  )

  const refresh = useCallback(() => setManualRefreshGeneration((generation) => generation + 1), [])

  return {
    projection,
    expandedRowIds,
    isRefreshing,
    toggleRowExpanded,
    loadCheckDetails,
    refresh
  }
}

import { useCallback, useEffect, useMemo, useRef } from 'react'
import {
  filterWorkspaceSpaceRows,
  isWorkspaceSpaceRowReadyToDelete,
  pruneWorkspaceSpaceSelectedIds,
  resolveWorkspaceSpaceInspectedWorktreeId,
  resolveWorkspaceSpaceTreemapZoomWorktreeId,
  sortWorkspaceSpaceRows
} from './workspace-space-presentation'
import { withWorkspaceSpaceVisitActivity } from './workspace-space-visit-activity'
import { getWorkspaceSpaceGitStatusRefreshCandidates } from '../decisions/workspace-space-git-status-order'
import {
  getSelectedDeletableWorkspaceRows,
  getVisibleDeletableWorkspaceIdentities,
  getWorkspaceSpaceWorktreeIdentity
} from './workspace-space-delete-selection'
import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getWorkspaceSpaceProgressLabel } from '../workspace-space-format'
import type { useWorkspaceSpaceManagerBindings } from './use-workspace-space-manager-bindings'
import type { useWorkspaceSpaceDecisionProjection } from '../decisions/use-workspace-space-decision-projection'
import type { useWorkspaceSpaceGitRefreshAction } from '../decisions/use-workspace-space-git-refresh-action'
import { useTranslate } from '@/i18n/use-translate'

const GIT_STATUS_REFRESH_CONCURRENCY = 6

type WorkspaceSpaceManagerBindings = ReturnType<typeof useWorkspaceSpaceManagerBindings>
type WorkspaceSpaceDecisionProjection = ReturnType<typeof useWorkspaceSpaceDecisionProjection>

export function useWorkspaceSpaceManagerProjection(args: {
  bindings: WorkspaceSpaceManagerBindings
  decision: WorkspaceSpaceDecisionProjection
  refreshWorkspaceGitStatus: ReturnType<typeof useWorkspaceSpaceGitRefreshAction>
}) {
  const t = useTranslate()
  const {
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    analysis,
    inspectedWorktreeId,
    isScanning,
    onlyDeletable,
    progress,
    query,
    selectedIds,
    gitStatusScanGenerationRef,
    gitStatusByWorktreeIdentityRef,
    inFlightGitStatusRefreshes,
    setGitStatusByWorktreeIdentity,
    setGitRefreshStateByWorktreeId,
    setInspectedWorktreeId,
    setSelectedIds,
    setTreemapZoomWorktreeId,
    sortDirection,
    sortKey,
    treemapZoomWorktreeId
  } = args.bindings
  const { decisionDetailsByWorktreeId, isWorktreeDeleting, sourceRows } = args.decision
  const refreshWorkspaceGitStatus = args.refreshWorkspaceGitStatus

  const isWorktreeUnavailableForDelete = useCallback(
    (worktree: WorkspaceSpaceWorktree): boolean => {
      if (isWorktreeDeleting(worktree)) {
        return true
      }
      return !isWorkspaceSpaceRowReadyToDelete(
        worktree,
        decisionDetailsByWorktreeId.get(getWorkspaceSpaceWorktreeIdentity(worktree))
      )
    },
    [decisionDetailsByWorktreeId, isWorktreeDeleting]
  )

  // Switch point: a visit counts as activity once terminals stop stamping Recent.
  const lastVisitedAtByWorktreeId = useAppStoreKey(
    'lastVisitedAtByWorktreeId',
    (lastVisitedAtByWorktreeId) =>
      ORCA_SIDEBAR_INPUTS_IS_MAIN ? lastVisitedAtByWorktreeId : undefined
  )
  const rows = useMemo(
    () =>
      sortWorkspaceSpaceRows(
        filterWorkspaceSpaceRows(
          withWorkspaceSpaceVisitActivity(sourceRows, lastVisitedAtByWorktreeId),
          query,
          onlyDeletable
        ).filter(
          (row) =>
            !onlyDeletable ||
            decisionDetailsByWorktreeId.get(getWorkspaceSpaceWorktreeIdentity(row))
              ?.canOpenWorkspace === true
        ),
        sortKey,
        sortDirection
      ),
    [
      decisionDetailsByWorktreeId,
      lastVisitedAtByWorktreeId,
      onlyDeletable,
      query,
      sortDirection,
      sortKey,
      sourceRows
    ]
  )

  const nextInspectedWorktreeId = resolveWorkspaceSpaceInspectedWorktreeId(
    sourceRows,
    inspectedWorktreeId
  )
  const nextSelectedIds = pruneWorkspaceSpaceSelectedIds(sourceRows, selectedIds)
  const nextTreemapZoomWorktreeId = resolveWorkspaceSpaceTreemapZoomWorktreeId(
    sourceRows,
    treemapZoomWorktreeId
  )
  // Repair scan-derived selection before commit so obsolete rows cannot flash after a new scan.
  if (inspectedWorktreeId !== nextInspectedWorktreeId) {
    // react-doctor-disable-next-line react-doctor/no-prop-callback-in-render
    setInspectedWorktreeId(nextInspectedWorktreeId)
  }
  if (nextSelectedIds !== selectedIds) {
    // react-doctor-disable-next-line react-doctor/no-prop-callback-in-render
    setSelectedIds(nextSelectedIds)
  }
  if (treemapZoomWorktreeId !== nextTreemapZoomWorktreeId) {
    // react-doctor-disable-next-line react-doctor/no-prop-callback-in-render
    setTreemapZoomWorktreeId(nextTreemapZoomWorktreeId)
  }

  const scanGeneration = analysis?.scannedAt ?? null
  useEffect(() => {
    if (gitStatusScanGenerationRef.current === scanGeneration) {
      return
    }
    gitStatusScanGenerationRef.current = scanGeneration
    gitStatusByWorktreeIdentityRef.current = new Map()
    inFlightGitStatusRefreshes.current.clear()
    setGitStatusByWorktreeIdentity(new Map())
    setGitRefreshStateByWorktreeId({})
  }, [
    analysis?.scannedAt,
    gitStatusByWorktreeIdentityRef,
    gitStatusScanGenerationRef,
    inFlightGitStatusRefreshes,
    scanGeneration,
    setGitRefreshStateByWorktreeId,
    setGitStatusByWorktreeIdentity
  ])

  // Filtering must not restart the queue, so its workers re-rank it when the filter changes.
  const visibleIdentitiesRef = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    visibleIdentitiesRef.current = new Set(
      filterWorkspaceSpaceRows(sourceRows, query, onlyDeletable).map(
        getWorkspaceSpaceWorktreeIdentity
      )
    )
  }, [sourceRows, query, onlyDeletable])

  useEffect(() => {
    const rankVisibleFirst = (worktrees: readonly WorkspaceSpaceWorktree[]) =>
      getWorkspaceSpaceGitStatusRefreshCandidates(worktrees, {
        activeWorktreeId,
        activeExecutionHostId: activeWorkspaceExecutionHostId,
        visibleWorktreeIdentities: visibleIdentitiesRef.current
      })
    let rankedIdentities = visibleIdentitiesRef.current
    let candidates = rankVisibleFirst(sourceRows)
    if (candidates.length === 0) {
      return
    }

    const takeNext = (): WorkspaceSpaceWorktree | undefined => {
      if (rankedIdentities !== visibleIdentitiesRef.current) {
        rankedIdentities = visibleIdentitiesRef.current
        candidates = rankVisibleFirst(candidates)
      }
      return candidates.shift()
    }

    let cancelled = false
    const runWorker = async (): Promise<void> => {
      while (!cancelled) {
        const worktree = takeNext()
        if (!worktree) {
          return
        }
        await refreshWorkspaceGitStatus(worktree)
      }
    }
    const workerCount = Math.min(GIT_STATUS_REFRESH_CONCURRENCY, candidates.length)
    void Promise.all(Array.from({ length: workerCount }, () => runWorker()))

    return () => {
      cancelled = true
    }
  }, [refreshWorkspaceGitStatus, sourceRows, activeWorktreeId, activeWorkspaceExecutionHostId])

  const zoomedWorktree =
    sourceRows.find(
      (row) =>
        getWorkspaceSpaceWorktreeIdentity(row) === nextTreemapZoomWorktreeId && row.status === 'ok'
    ) ?? null
  const inspectedWorktree =
    rows.find((row) => getWorkspaceSpaceWorktreeIdentity(row) === nextInspectedWorktreeId) ??
    zoomedWorktree ??
    rows.find((row) => row.status === 'ok') ??
    null
  const selectedDeletableRows = useMemo(
    () => getSelectedDeletableWorkspaceRows(rows, nextSelectedIds, isWorktreeUnavailableForDelete),
    [isWorktreeUnavailableForDelete, nextSelectedIds, rows]
  )
  const selectedDeletableIdentities = useMemo(
    () => selectedDeletableRows.map(getWorkspaceSpaceWorktreeIdentity),
    [selectedDeletableRows]
  )
  const selectedDeletableIdSet = useMemo(
    () => new Set(selectedDeletableIdentities),
    [selectedDeletableIdentities]
  )
  const visibleDeletableIdentities = useMemo(
    () => getVisibleDeletableWorkspaceIdentities(rows, isWorktreeUnavailableForDelete),
    [isWorktreeUnavailableForDelete, rows]
  )
  const allVisibleSelected =
    visibleDeletableIdentities.length > 0 &&
    visibleDeletableIdentities.every((id) => nextSelectedIds.has(id))
  const someVisibleSelected = visibleDeletableIdentities.some((id) => nextSelectedIds.has(id))
  const visibleSelectionState: boolean | 'mixed' = allVisibleSelected
    ? true
    : someVisibleSelected
      ? 'mixed'
      : false
  const isInitialScan = isScanning && !analysis
  const hasRows = sourceRows.length > 0
  const progressLabel = getWorkspaceSpaceProgressLabel(progress, t)
  const repoErrors = analysis?.repos.filter((repo) => repo.error !== null) ?? []
  const selectedReclaimableBytes = useMemo(
    () =>
      rows
        .filter((row) => selectedDeletableIdSet.has(getWorkspaceSpaceWorktreeIdentity(row)))
        .reduce((sum, row) => sum + row.reclaimableBytes, 0),
    [rows, selectedDeletableIdSet]
  )

  return {
    isWorktreeUnavailableForDelete,
    rows,
    nextInspectedWorktreeId,
    nextSelectedIds,
    nextTreemapZoomWorktreeId,
    inspectedWorktree,
    zoomedWorktree,
    selectedDeletableRows,
    selectedDeletableIdentities,
    visibleDeletableIdentities,
    // Compatibility aliases retained for existing consumers; both are identities now.
    selectedDeletableIds: selectedDeletableIdentities,
    visibleDeletableIds: visibleDeletableIdentities,
    allVisibleSelected,
    visibleSelectionState,
    isInitialScan,
    hasRows,
    progressLabel,
    repoErrors,
    selectedReclaimableBytes
  }
}

import {
  matchesWorkspaceCheckout,
  workspaceBranchOnly
} from '../decisions/workspace-space-decision-details'
import { getWorkspaceSpaceWorktreeRecord } from '../decisions/workspace-space-decision-inputs'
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
import type { WorkspaceSpaceWorktree } from '#shared/workspace-disk-space/workspace-space-types'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '#shared/sidebar-list/feed/sidebar-inputs-switch'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getWorkspaceSpaceBranchLabel,
  getWorkspaceSpaceProgressLabel
} from '../workspace-space-format'
import type { useWorkspaceSpaceManagerBindings } from './use-workspace-space-manager-bindings'
import type { useWorkspaceSpaceDecisionProjection } from '../decisions/use-workspace-space-decision-projection'
import type { useWorkspaceSpaceGitRefreshAction } from '../decisions/use-workspace-space-git-refresh-action'
import { useTranslate, type Translate } from '@/i18n/use-translate'

const GIT_STATUS_REFRESH_CONCURRENCY = 6

type WorkspaceSpaceManagerBindings = ReturnType<typeof useWorkspaceSpaceManagerBindings>
type WorkspaceSpaceDecisionProjection = ReturnType<typeof useWorkspaceSpaceDecisionProjection>

type ProjectionArgs = {
  bindings: WorkspaceSpaceManagerBindings
  decision: WorkspaceSpaceDecisionProjection
  refreshWorkspaceGitStatus: ReturnType<typeof useWorkspaceSpaceGitRefreshAction>
}

export function useWorkspaceSpaceManagerProjection(args: ProjectionArgs) {
  const t = useTranslate()
  const {
    analysis,
    inspectedWorktreeId,
    isScanning,
    onlyDeletable,
    progress,
    query,
    selectedIds,
    setInspectedWorktreeId,
    setSelectedIds,
    setTreemapZoomWorktreeId,
    sortDirection,
    sortKey,
    treemapZoomWorktreeId
  } = args.bindings
  const { decisionDetailsByWorktreeId, isWorktreeDeleting, displayRows: sourceRows } = args.decision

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
          onlyDeletable,
          (row) => {
            const branch = decisionDetailsByWorktreeId.get(
              getWorkspaceSpaceWorktreeIdentity(row)
            )?.inspectedBranch
            return (branch ?? row.branch) || getWorkspaceSpaceBranchLabel(row, t, branch)
          }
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
      sourceRows,
      t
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

  const inspectGitStatus = useWorkspaceSpaceGitQueue(args, t)

  const zoomTarget =
    sourceRows.find(
      (row) =>
        getWorkspaceSpaceWorktreeIdentity(row) === nextTreemapZoomWorktreeId && row.status === 'ok'
    ) ?? null
  // Saved scans have no folder details to draw, but the breakdown still follows the clicked tile.
  const zoomedWorktree = zoomTarget?.topLevelItems.length ? zoomTarget : null
  const inspectedWorktree =
    rows.find((row) => getWorkspaceSpaceWorktreeIdentity(row) === nextInspectedWorktreeId) ??
    zoomTarget ??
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
    inspectGitStatus,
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

type GitWorkers = {
  active: number
  next?: () => Promise<void> | undefined
  inspect?: (row: WorkspaceSpaceWorktree) => void
  inspected?: string
  retry?: string
}

async function runGitWorker(workers: GitWorkers): Promise<void> {
  workers.active++
  try {
    for (;;) {
      const read = workers.next?.()
      if (!read) {
        return
      }
      await read
    }
  } finally {
    workers.active--
  }
}

function useWorkspaceSpaceGitQueue(
  { bindings, decision, refreshWorkspaceGitStatus }: ProjectionArgs,
  t: Translate
) {
  const {
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    analysis,
    gitStatusScanGenerationRef,
    gitStatusByWorktreeIdentityRef,
    gitStatusRequests,
    setGitStatusByWorktreeIdentity,
    setGitRefreshStateByWorktreeId,
    onlyDeletable,
    query,
    repos
  } = bindings
  const { sourceRows } = decision

  // Workspace switches replace pending reads, but in-flight reads still occupy slots.
  const gitWorkers = useRef<GitWorkers>({ active: 0 })
  const scanGeneration = analysis?.scannedAt ?? null
  useEffect(() => {
    if (gitStatusScanGenerationRef.current === scanGeneration) {
      return
    }
    gitStatusScanGenerationRef.current = scanGeneration
    gitStatusByWorktreeIdentityRef.current = new Map()
    gitStatusRequests.current.clear()
    setGitStatusByWorktreeIdentity(new Map())
    setGitRefreshStateByWorktreeId({})
  }, [
    gitStatusByWorktreeIdentityRef,
    gitStatusScanGenerationRef,
    gitStatusRequests,
    scanGeneration,
    setGitRefreshStateByWorktreeId,
    setGitStatusByWorktreeIdentity
  ])

  // Invalidate inspected primaries even if the checkout switches back before the next hover.
  const { worktreesByRepo } = bindings
  useEffect(() => {
    const stale: string[] = []
    let current: WorkspaceSpaceWorktree | undefined
    const workers = gitWorkers.current
    for (const [key, request] of gitStatusRequests.current) {
      const { checkout } = request
      if (
        !checkout ||
        matchesWorkspaceCheckout(
          checkout,
          getWorkspaceSpaceWorktreeRecord(worktreesByRepo, checkout.worktree)
        )
      ) {
        continue
      }
      gitStatusRequests.current.delete(key)
      const identity = getWorkspaceSpaceWorktreeIdentity(checkout.worktree)
      stale.push(identity)
      if (workers.inspected === identity) {
        current = checkout.worktree
      }
    }
    if (stale.length === 0) {
      return
    }
    const next = new Map(gitStatusByWorktreeIdentityRef.current)
    for (const id of stale) {
      const status = next.get(id)
      if (status) {
        next.set(id, workspaceBranchOnly(status))
      }
    }
    gitStatusByWorktreeIdentityRef.current = next
    setGitStatusByWorktreeIdentity(next)
    setGitRefreshStateByWorktreeId((previous) => {
      const filtered = { ...previous }
      for (const id of stale) {
        delete filtered[id]
      }
      return filtered
    })
    if (current) {
      workers.inspect?.(current)
    }
  }, [
    worktreesByRepo,
    gitStatusRequests,
    gitStatusByWorktreeIdentityRef,
    setGitStatusByWorktreeIdentity,
    setGitRefreshStateByWorktreeId
  ])

  // Filtering must not restart the queue, so its workers re-rank it when the filter changes.
  const visibleIdentitiesRef = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    visibleIdentitiesRef.current = new Set(
      filterWorkspaceSpaceRows(sourceRows, query, onlyDeletable, (row) =>
        row.isMainWorktree ? undefined : getWorkspaceSpaceBranchLabel(row, t)
      ).map(getWorkspaceSpaceWorktreeIdentity)
    )
  }, [sourceRows, query, onlyDeletable, t])

  const inspectGitStatus = useCallback((row: WorkspaceSpaceWorktree, open: boolean) => {
    const workers = gitWorkers.current
    if (!open) {
      if (workers.inspected === getWorkspaceSpaceWorktreeIdentity(row)) {
        delete workers.inspected
        delete workers.retry
      }
    } else if (row.status === 'ok' && !row.isFolder) {
      workers.inspected = getWorkspaceSpaceWorktreeIdentity(row)
      workers.retry = workers.inspected
      workers.inspect?.(row)
    }
  }, [])
  useEffect(() => {
    const rankVisibleFirst = (worktrees: readonly WorkspaceSpaceWorktree[]) =>
      getWorkspaceSpaceGitStatusRefreshCandidates(worktrees, {
        activeWorktreeId,
        activeExecutionHostId: activeWorkspaceExecutionHostId,
        visibleWorktreeIdentities: visibleIdentitiesRef.current
      })
    let rankedIdentities = visibleIdentitiesRef.current
    let candidates = rankVisibleFirst(sourceRows)
    const workers = gitWorkers.current
    let priority = workers.inspected
      ? sourceRows.find(
          (row) =>
            row.status === 'ok' &&
            !row.isFolder &&
            getWorkspaceSpaceWorktreeIdentity(row) === workers.inspected
        )
      : undefined
    const takeNext = (): WorkspaceSpaceWorktree | undefined => {
      if (priority) {
        const row = priority
        priority = undefined
        if (workers.inspected === getWorkspaceSpaceWorktreeIdentity(row)) {
          if (!row.isMainWorktree) {
            candidates = candidates.filter(
              (candidate) => getWorkspaceSpaceWorktreeIdentity(candidate) !== workers.inspected
            )
          }
          return row
        }
      }
      if (rankedIdentities !== visibleIdentitiesRef.current) {
        rankedIdentities = visibleIdentitiesRef.current
        candidates = rankVisibleFirst(candidates)
      }
      return candidates.shift()
    }

    workers.next = () => {
      const worktree = takeNext()
      if (!worktree) {
        return undefined
      }
      const retryFailed = workers.retry === getWorkspaceSpaceWorktreeIdentity(worktree)
      if (retryFailed) {
        delete workers.retry
      }
      return refreshWorkspaceGitStatus(worktree, retryFailed)
    }
    // Read primary checkouts on demand and let a reopened card retry a failed request.
    workers.inspect = (row) => {
      priority = row
      if (workers.active < GIT_STATUS_REFRESH_CONCURRENCY) {
        void runGitWorker(workers)
      }
    }
    const count = Math.min(
      GIT_STATUS_REFRESH_CONCURRENCY - workers.active,
      candidates.length + (priority ? 1 : 0)
    )
    for (let i = 0; i < count; i++) {
      void runGitWorker(workers)
    }
    return () => {
      delete workers.next
      delete workers.inspect
    }
  }, [
    refreshWorkspaceGitStatus,
    repos, // A paired owner can arrive after the scan, even if the catalog size stays the same.
    sourceRows,
    activeWorktreeId,
    activeWorkspaceExecutionHostId
  ])

  return inspectGitStatus
}

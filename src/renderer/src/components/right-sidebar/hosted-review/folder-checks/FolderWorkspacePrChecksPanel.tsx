import { selectWorkspaceLastActivityAt } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import type { CheckDetailsReadOptions } from '../../checks-panel/refresh/use-checks-list-state'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { PRCheckDetail, PRCheckRunDetails } from '#shared/github/checks/check-types'
import { getFolderWorkspaceHostIdentity } from '#shared/folder-workspaces/folder-workspace-worktree'
import { getAttachedWorktreesForFolderWorkspace } from '../../folder-workspaces/folder-workspace-attached-worktrees'
import { FolderWorkspacePrChecksRow } from './FolderWorkspacePrChecksRow'
import type { ParentPrChecksRefreshOutcome, ParentPrChecksRow } from './parent-pr-checks-row-types'
import {
  createChangedReviewChecksReader,
  getParentPrChecksRefreshCandidates,
  reviewFetchOwner,
  runLimitedParentPrChecksRefreshes
} from './parent-pr-checks-refresh'
import { createParentPrChecksProjectionSelector } from './parent-pr-checks-projection-selector'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { FolderWorkspaceEmptyState } from '../../folder-workspaces/folder-workspace-empty-state'
import { appStoreActions } from '@/store/actions'

type FolderWorkspacePrChecksPanelProps = {
  isVisible?: boolean
}

export default function FolderWorkspacePrChecksPanel({
  isVisible = true
}: FolderWorkspacePrChecksPanelProps): React.JSX.Element {
  const t = useTranslate()
  const executionHostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const activeWorkspaceKey = useAppStoreKey('activeWorkspaceKey')
  const folderWorkspaces = useAppStore((s) => selectFolderWorkspaces(s))
  const childrenByParentIdentity = useAppStoreWithHostStatuses(
    selectSidebarChildrenByParentIdentity
  )
  const repos = useAppStoreKey('repos')
  const settings = useAppStoreKey('settings')
  const fetchHostedReviewForBranch = appStoreActions.fetchHostedReviewForBranch
  const fetchPRChecks = appStoreActions.fetchPRChecks
  const fetchPRCheckDetails = appStoreActions.fetchPRCheckDetails
  const [refreshOutcomes, setRefreshOutcomes] = useState<
    ReadonlyMap<string, ParentPrChecksRefreshOutcome>
  >(() => new Map())
  const [readingContextKeys, setReadingContextKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [readChangedReviewChecks] = useState(() =>
    createChangedReviewChecksReader({
      fetchPRChecks,
      onReadingChange: (contextKey, isReading) =>
        setReadingContextKeys((current) => {
          const next = new Set(current)
          if (isReading) {
            next.add(contextKey)
          } else {
            next.delete(contextKey)
          }
          return next
        })
    })
  )
  const [expandedRowIds, setExpandedRowIds] = useState<ReadonlySet<string>>(() => new Set())
  const [manualRefreshGeneration, setManualRefreshGeneration] = useState(0)
  const lastForcedManualRefreshGenerationRef = useRef(0)

  const { folderWorkspace, childWorktrees } = useMemo(
    () =>
      getAttachedWorktreesForFolderWorkspace({
        executionHostId,
        activeWorkspaceKey,
        activeWorktreeId,
        folderWorkspaces,
        childrenByParentIdentity
      }),
    [
      executionHostId,
      activeWorkspaceKey,
      activeWorktreeId,
      folderWorkspaces,
      childrenByParentIdentity
    ]
  )
  const projectionSelector = useMemo(
    () =>
      createParentPrChecksProjectionSelector({
        worktrees: childWorktrees,
        repos,
        settings,
        refreshOutcomes
      }),
    [childWorktrees, repos, settings, refreshOutcomes]
  )
  const projection = useAppStore(projectionSelector)
  const folderWorkspaceIdentity = folderWorkspace
    ? getFolderWorkspaceHostIdentity(folderWorkspace)
    : null
  const headerSummary = useMemo(
    () => formatReviewChecksHeaderSummary(projection.summary),
    [projection.summary]
  )
  const refreshCandidates = useMemo(
    () => getParentPrChecksRefreshCandidates({ worktrees: childWorktrees, repos }),
    [childWorktrees, repos]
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
    if (!isVisible || !folderWorkspaceIdentity || childWorktrees.length === 0) {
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
    isVisible,
    folderWorkspaceIdentity,
    childWorktrees.length,
    fetchHostedReviewForBranch,
    fetchPRChecks,
    refreshCandidateSignature,
    manualRefreshGeneration
  ])

  useEffect(() => {
    if (isVisible) {
      readChangedReviewChecks(projection.rows, refreshOutcomes, repos)
    }
  }, [isVisible, projection.rows, refreshOutcomes, repos, readChangedReviewChecks])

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
    (
      row: ParentPrChecksRow,
      check: PRCheckDetail,
      options?: CheckDetailsReadOptions
    ): Promise<PRCheckRunDetails | null> => {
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
        {
          ...reviewFetchOwner(repos, row.repo),
          ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
        }
      )
    },
    [fetchPRCheckDetails, repos]
  )

  if (!folderWorkspace) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {t(
          'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.unavailable',
          'PR checks are only shown for folder workspaces.'
        )}
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-foreground">
              {t(
                'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.reviewChecks',
                'Review checks'
              )}
            </div>
            {headerSummary ? (
              <div className="mt-1 truncate text-xs text-muted-foreground">{headerSummary}</div>
            ) : null}
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => setManualRefreshGeneration((generation) => generation + 1)}
                disabled={childWorktrees.length === 0 || isRefreshing}
                aria-label={t(
                  'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.refresh',
                  'Refresh PR checks'
                )}
              >
                <RefreshCw className={cn('size-3.5', isRefreshing && 'animate-spin')} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {t(
                'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.refresh',
                'Refresh PR checks'
              )}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      {childWorktrees.length === 0 ? (
        <FolderWorkspaceEmptyState
          folderWorkspace={folderWorkspace}
          title={t(
            'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.emptyTitle',
            'No attached worktrees yet'
          )}
          copy={t(
            'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.emptyCopy',
            'PR checks will appear here after worktrees are attached to this folder workspace.'
          )}
        />
      ) : (
        <div className="worktree-sidebar-scrollbar min-h-0 flex-1 overflow-y-auto py-2 pl-2">
          <div className="space-y-1">
            {projection.rows.map((row) => (
              <FolderWorkspacePrChecksRow
                key={row.id}
                row={row}
                expanded={expandedRowIds.has(row.id)}
                isReadingChecks={readingContextKeys.has(row.checkDetailsContextKey)}
                onToggle={toggleRowExpanded}
                onLoadCheckDetails={loadCheckDetails}
                onReviewMerged={() => setManualRefreshGeneration((generation) => generation + 1)}
                refreshGeneration={manualRefreshGeneration}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function formatReviewChecksHeaderSummary(
  summary: {
    attached: number
    failing: number
    pending: number
    passing: number
  },
  t: Translate = translate
): string | null {
  if (summary.attached === 0) {
    return null
  }
  const worktreeCount = formatWorktreeCount(summary.attached, t)
  const attentionParts = [
    summary.failing > 0 ? formatFailingCount(summary.failing, t) : null,
    summary.pending > 0 ? formatPendingCount(summary.pending, t) : null
  ].filter((part): part is string => part !== null)

  if (attentionParts.length > 0) {
    return [...attentionParts, worktreeCount].join(' · ')
  }
  if (summary.passing === summary.attached) {
    return [
      worktreeCount,
      t(
        'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.allChecksPassing',
        'all checks passing'
      )
    ].join(' · ')
  }
  return worktreeCount
}

function formatWorktreeCount(count: number, t: Translate = translate): string {
  return t(
    'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.worktreeCountLabel',
    '{{count}} worktrees',
    { count, defaultValue_one: '{{count}} worktree' }
  )
}

function formatFailingCount(count: number, t: Translate = translate): string {
  return t(
    'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.failingCountLabel',
    '{{count}} failing',
    { count, defaultValue_one: '{{count}} failing' }
  )
}

function formatPendingCount(count: number, t: Translate = translate): string {
  return t(
    'auto.components.rightSidebar.FolderWorkspacePrChecksPanel.pendingCountLabel',
    '{{count}} pending',
    { count, defaultValue_one: '{{count}} pending' }
  )
}

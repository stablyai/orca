import { PRCheckEmptyDetails } from '@/components/github/pr-check-empty-details'
import { PRChecksTabLoading } from '@/components/github/pr-check-tab-loading'
import { isCompletePRCheckOwner } from '#shared/github/checks/complete-pr-check-owner'
import { getPRCheckRerunHeadSha } from '#shared/github/checks/pr-check-head'
import { usePRCheckRefreshOwner } from '@/lib/work-items/github/use-pr-check-refresh-owner'
import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { cn } from '@/lib/class-names'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'
import { CHECK_COLOR } from '@/components/right-sidebar/checks-panel/presentation/check-presentation'
import {
  createGitHubChecksTabState,
  resolveGitHubChecksTabState,
  toggleGitHubChecksTabExpandedKey
} from '@/components/github/github-checks-tab-state'
import {
  canUseGitHubRepoContext,
  getGitHubSourceRuntimeHost
} from '@/lib/work-items/github/github-source-runtime-context'
import { getBrokenChecks } from '#shared/source-control/checks/pr-checks-fix-prompt'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '#shared/github/work-items/work-item-types'
import {
  type TaskSourceContext,
  getTaskSourceCacheScope
} from '#shared/work-items/task-source-context'

import { sortChecksBySeverity } from '#shared/source-control/checks/pr-check-severity-order'
import {
  getCheckCountChips,
  getCheckCounts,
  getOverallCheckCounts,
  getChecksSummaryLabel
} from '@/components/github/pr-check-counts'
import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import { getCheckDetailsKey } from '@/components/github/pr-check-presentation'
import { getChecksTabSummaryPresentation } from './checks-tab-summary'
import { renderCheckRow } from './checks-tab-check-row'
import {
  fixBrokenGitHubChecks,
  refreshGitHubChecksTab,
  rerunGitHubChecksTab
} from './checks-tab-actions'
import { requestGitHubCheckDetails } from './checks-tab-request-details'
import { ChecksTabActions, ChecksTabCompactHeader } from './checks-tab-header'
import { useTranslate } from '@/i18n/use-translate'

/** Identity token for one checks context; compared by reference so a stale refresh is dropped. */
type ChecksContextOwner = Record<string, never>

export function ChecksTab({
  item,
  repoPath,
  repoId,
  sourceContext,
  headSha,
  checks,
  loading,
  variant = 'compact',
  onChecksUpdated
}: {
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  headSha: string | undefined
  checks: GitHubWorkItemDetails['checks']
  loading: boolean
  variant?: 'compact' | 'page'
  onChecksUpdated: (checks: PRCheckDetail[], refreshedOwner?: GitHubWorkItem) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { checkOwner, onOwnerUpdated } = usePRCheckRefreshOwner(item, sourceContext)
  const [fixingChecks, setFixingChecks] = useState(false)
  const mountedRef = useMountedRef()
  const prRepo = useMemo(() => resolvePullRequestRepo(item), [item])
  const nextCheckDetailsRequestIdRef = useRef(0)
  const checkDetailsContextKey = [
    sourceContext ? getTaskSourceCacheScope(sourceContext) : 'local',
    repoId ?? item.repoId ?? '',
    repoPath ?? '',
    prRepo ? githubRepoIdentityKey(prRepo) : '',
    item.id,
    item.number,
    headSha ?? ''
  ].join('\0')
  const [checksState, setChecksState] = useState(() =>
    createGitHubChecksTabState(checks, checkDetailsContextKey)
  )
  const resolvedChecksState = resolveGitHubChecksTabState(
    checksState,
    checks,
    checkDetailsContextKey
  )
  const committedChecksContextOwnerRef = useRef(resolvedChecksState.contextOwner)
  const nextChecksRefreshRequestIdRef = useRef(0)
  const activeChecksRefreshRequestIdRef = useRef<number | null>(null)
  const [refreshingOwner, setRefreshingOwner] = useState<{
    contextOwner: object
    requestId: number
  } | null>(null)
  const refreshing = refreshingOwner?.contextOwner === resolvedChecksState.contextOwner
  const [rerunningOwner, setRerunningOwner] = useState<object | null>(null)
  const rerunning = rerunningOwner === resolvedChecksState.contextOwner
  useLayoutEffect(() => {
    committedChecksContextOwnerRef.current = resolvedChecksState.contextOwner
  }, [resolvedChecksState.contextOwner])
  if (resolvedChecksState !== checksState) {
    // Why: a parent check refresh replaces the source list; reset local state before stale rows/details can paint.
    setChecksState(resolvedChecksState)
  }
  const { localChecks, expandedCheckKey, detailsByCheckKey } = resolvedChecksState
  const list = useMemo(() => localChecks ?? checks ?? [], [checks, localChecks])
  const runtimeHost = getGitHubSourceRuntimeHost(sourceContext)
  const canUseChecksRepoContext = canUseGitHubRepoContext(repoPath, sourceContext)
  const sorted = sortChecksBySeverity(list)
  const failedChecks = getBrokenChecks(list)
  const counts = getCheckCounts(list)
  const overallCounts = getOverallCheckCounts(list, checkOwner)
  const summaryLabel = getChecksSummaryLabel(list, checkOwner, t)
  const { SummaryIcon, summaryColor } = getChecksTabSummaryPresentation(overallCounts)
  const canFixBrokenChecks = Boolean((repoId ?? item.repoId) && failedChecks.length > 0)

  const handleRefresh = useCallback(
    async (expectedContextOwner?: ChecksContextOwner): Promise<PRCheckDetail[] | null> =>
      refreshGitHubChecksTab(
        {
          canUseChecksRepoContext,
          runtimeHost,
          sourceContext,
          repoId,
          repoPath,
          item: checkOwner,
          onOwnerUpdated,
          itemNumber: item.number,
          itemRepoId: item.repoId,
          headSha: checkOwner.headSha,
          prRepo,
          mountedRef,
          committedChecksContextOwnerRef,
          nextChecksRefreshRequestIdRef,
          activeChecksRefreshRequestIdRef,
          nextCheckDetailsRequestIdRef,
          setChecksState,
          setRefreshingOwner,
          setRerunningOwner,
          onChecksUpdated
        },
        expectedContextOwner
      ),
    [
      canUseChecksRepoContext,
      item,
      checkOwner,
      mountedRef,
      onChecksUpdated,
      onOwnerUpdated,
      runtimeHost,
      prRepo,
      repoId,
      repoPath,
      sourceContext
    ]
  )

  const handleRerun = useCallback(
    async (failedOnly: boolean): Promise<void> =>
      rerunGitHubChecksTab(
        {
          canUseChecksRepoContext,
          runtimeHost,
          sourceContext,
          repoId,
          repoPath,
          item: checkOwner,
          onOwnerUpdated,
          itemNumber: checkOwner.number,
          itemRepoId: checkOwner.repoId,
          headSha: checkOwner.headSha,
          prRepo,
          mountedRef,
          committedChecksContextOwnerRef,
          nextChecksRefreshRequestIdRef,
          activeChecksRefreshRequestIdRef,
          nextCheckDetailsRequestIdRef,
          setChecksState,
          setRefreshingOwner,
          setRerunningOwner,
          onChecksUpdated
        },
        getPRCheckRerunHeadSha(list, checkOwner.headSha),
        failedOnly,
        rerunning
      ),
    [
      canUseChecksRepoContext,
      checkOwner,
      list,
      mountedRef,
      onChecksUpdated,
      onOwnerUpdated,
      prRepo,
      runtimeHost,
      rerunning,
      repoId,
      repoPath,
      sourceContext
    ]
  )

  const handleFixBrokenChecks = useCallback(async (): Promise<void> => {
    await fixBrokenGitHubChecks({
      item,
      repoId,
      repoPath,
      prRepo,
      sourceContext,
      fixingChecks,
      failedChecksLength: failedChecks.length,
      list,
      mountedRef,
      setFixingChecks
    })
  }, [
    failedChecks.length,
    fixingChecks,
    item,
    list,
    mountedRef,
    prRepo,
    repoId,
    repoPath,
    sourceContext
  ])

  const requestCheckDetails = useCallback(
    (check: PRCheckDetail, key: string): void => {
      requestGitHubCheckDetails(
        {
          canUseChecksRepoContext,
          runtimeHost,
          sourceContext,
          repoId,
          repoPath,
          item,
          onOwnerUpdated,
          itemNumber: item.number,
          itemRepoId: item.repoId,
          headSha,
          prRepo,
          mountedRef,
          committedChecksContextOwnerRef,
          nextChecksRefreshRequestIdRef,
          activeChecksRefreshRequestIdRef,
          nextCheckDetailsRequestIdRef,
          setChecksState,
          setRefreshingOwner,
          setRerunningOwner,
          onChecksUpdated
        },
        check,
        key
      )
    },
    [
      canUseChecksRepoContext,
      headSha,
      item,
      mountedRef,
      onChecksUpdated,
      onOwnerUpdated,
      runtimeHost,
      prRepo,
      repoId,
      repoPath,
      sourceContext
    ]
  )

  const handleToggleCheckDetails = useCallback(
    (check: PRCheckDetail): void => {
      const key = getCheckDetailsKey(check)
      setChecksState((current) => toggleGitHubChecksTabExpandedKey(current, key))
      if (detailsByCheckKey[key]) {
        return
      }
      requestCheckDetails(check, key)
    },
    [detailsByCheckKey, requestCheckDetails]
  )

  const { refreshAction, rerunAction, secondaryActions, actions } = ChecksTabActions({
    variant,
    canUseChecksRepoContext,
    refreshing,
    rerunning,
    fixingChecks,
    canFixBrokenChecks,
    failedChecksLength: failedChecks.length,
    listLength: list.length,
    holdRerunSlot: loading && list.length === 0,
    onRefresh: () => {
      void handleRefresh()
    },
    onRerun: (failedOnly) => {
      void handleRerun(failedOnly)
    },
    onFix: () => {
      void handleFixBrokenChecks()
    },
    t
  })
  const compactHeader = (
    <ChecksTabCompactHeader
      SummaryIcon={SummaryIcon}
      summaryColor={summaryColor}
      counts={overallCounts}
      showSummary={isCompletePRCheckOwner(checkOwner)}
      summaryLoading={loading && list.length === 0}
      summaryLabel={summaryLabel}
      listLength={list.length}
      refreshAction={refreshAction}
      rerunAction={rerunAction}
      secondaryActions={secondaryActions}
    />
  )

  if (loading && list.length === 0) {
    return <PRChecksTabLoading variant={variant} compactHeader={compactHeader} actions={actions} />
  }
  if (list.length === 0) {
    return (
      <PRCheckEmptyDetails
        dialog
        owner={checkOwner}
        variant={variant}
        compactHeader={compactHeader}
        actions={actions}
        SummaryIcon={SummaryIcon}
        summaryColor={summaryColor}
        summaryLabel={summaryLabel}
        needsLocalRepo={!repoId && !canUseChecksRepoContext}
      />
    )
  }
  if (variant === 'page') {
    const countChips = getCheckCountChips(counts, t)
    return (
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          {overallCounts.pending > 0 && overallCounts.failing === 0 ? (
            <SpinnerFrame>
              <SummaryIcon className={cn('block size-4', summaryColor)} />
            </SpinnerFrame>
          ) : (
            <SummaryIcon className={cn('size-4 shrink-0', summaryColor)} />
          )}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="truncate text-[13px] font-medium text-foreground">{summaryLabel}</span>
            {countChips.length > 1 && (
              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                {countChips.map((chip, i) => (
                  <React.Fragment key={chip.tone}>
                    {i > 0 && <span className="opacity-40">·</span>}
                    <span className={CHECK_COLOR[chip.tone]}>{chip.label}</span>
                  </React.Fragment>
                ))}
              </span>
            )}
          </div>
          {actions}
        </div>
        <div className="overflow-hidden rounded-lg border border-border/50 bg-card/50 shadow-xs">
          {sorted.map((check, index) => (
            <div
              key={getCheckDetailsKey(check)}
              className={cn(index > 0 && 'border-t border-border/40')}
            >
              {renderCheckRow({
                check,
                variant,
                expandedCheckKey,
                detailsByCheckKey,
                onToggle: handleToggleCheckDetails,
                requestCheckDetails
              })}
            </div>
          ))}
        </div>
      </div>
    )
  }
  return (
    <>
      {compactHeader}
      <div className="max-h-[280px] overflow-y-auto p-1 scrollbar-sleek">
        {sorted.map((check) =>
          renderCheckRow({
            check,
            variant,
            expandedCheckKey,
            detailsByCheckKey,
            onToggle: handleToggleCheckDetails,
            requestCheckDetails
          })
        )}
      </div>
    </>
  )
}

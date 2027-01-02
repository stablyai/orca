import { isCompletePRCheckOwner } from '#shared/github/checks/complete-pr-check-owner'
import { getPRCheckRerunHeadSha } from '#shared/github/checks/pr-check-head'
import { usePRCheckRefreshOwner } from '@/lib/work-items/github/use-pr-check-refresh-owner'
import { getChecksTabSummaryPresentation } from '@/components/github-item-dialog/inspect-pull-request/checks-tab-summary'
import React, {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  createGitHubChecksTabState,
  resolveGitHubChecksTabState,
  toggleGitHubChecksTabExpandedKey,
  type GitHubChecksContextOwner
} from '@/components/github/github-checks-tab-state'

import { getCheckDetailsKey } from '@/components/github/pr-check-presentation'
import {
  getCheckCounts,
  getOverallCheckCounts,
  getChecksSummaryLabel
} from '@/components/github/pr-check-counts'
import { getBrokenChecks } from '#shared/source-control/checks/pr-checks-fix-prompt'
import { sortChecksBySeverity } from '#shared/source-control/checks/pr-check-severity-order'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '#shared/work-items/task-source-context'

import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import {
  canUseGitHubRepoContext,
  getGitHubSourceRuntimeHost
} from '@/lib/work-items/github/github-source-runtime-context'
import { refreshPRChecks } from '@/components/github/pr-checks-refresh'
import { rerunPRChecks } from '@/components/github/pr-checks-rerun'
import { requestPRCheckDetails } from '@/components/github/pr-check-details-request'
import { CHECK_REQUEST_TEXTS } from './request-texts'
import { fixBrokenPullRequestChecks } from './fix-launch'
import { ChecksCompactHeader, buildChecksToolbar } from './toolbar'
import { CheckRow } from './row'
import { ChecksFixDialog } from './fix-dialog'
import { ChecksTabLayouts } from './layouts'
import { useTranslate } from '@/i18n/use-translate'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '#shared/github/work-items/work-item-types'
import type { PRCheckDetail } from '#shared/github/checks/check-types'

export function ChecksTab({
  item,
  repoPath,
  repoId,
  sourceContext,
  headSha,
  checks,
  loading,
  variant = 'compact',
  fixRequested = false,
  onFixRequestHandled,
  onFixingChange,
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
  /** The status bar asked for Fix checks before this tab mounted. */
  fixRequested?: boolean
  onFixRequestHandled?: () => void
  /** Mirrors the fix launch's in-flight state to the page's status bar. */
  onFixingChange?: (fixing: boolean) => void
  onChecksUpdated: (checks: PRCheckDetail[], refreshedOwner?: GitHubWorkItem) => void
}): React.JSX.Element {
  const t = useTranslate()
  const targetRepoId = repoId ?? item.repoId
  const { checkOwner, onOwnerUpdated } = usePRCheckRefreshOwner(item, sourceContext)
  const [fixingChecks, setFixingChecks] = useState(false)
  const [fixChecksComposerPrompt, setFixChecksComposerPrompt] = useState<string | null>(null)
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
    contextOwner: GitHubChecksContextOwner
    requestId: number
  } | null>(null)
  const refreshing = refreshingOwner?.contextOwner === resolvedChecksState.contextOwner
  const [rerunningOwner, setRerunningOwner] = useState<GitHubChecksContextOwner | null>(null)
  const rerunning = rerunningOwner === resolvedChecksState.contextOwner
  useLayoutEffect(() => {
    committedChecksContextOwnerRef.current = resolvedChecksState.contextOwner
  }, [resolvedChecksState.contextOwner])
  if (resolvedChecksState !== checksState) {
    // Why: reconcile before paint when a parent check refresh replaces the source list, so stale rows/details never show.
    setChecksState(resolvedChecksState)
  }
  const { localChecks, expandedCheckKey, detailsByCheckKey } = resolvedChecksState
  const list = useMemo(() => localChecks ?? checks ?? [], [checks, localChecks])
  // Why: parses a fresh host object per call, so memoize to keep the check action callbacks stable.
  const runtimeHost = useMemo(() => getGitHubSourceRuntimeHost(sourceContext), [sourceContext])
  const canUseChecksRepoContext = canUseGitHubRepoContext(repoPath, sourceContext)
  const sorted = useMemo(() => sortChecksBySeverity(list), [list])
  const failedChecks = useMemo(() => getBrokenChecks(list), [list])
  const counts = useMemo(() => getCheckCounts(list), [list])
  const overallCounts = useMemo(() => getOverallCheckCounts(list, checkOwner), [list, checkOwner])
  const summaryLabel = getChecksSummaryLabel(list, checkOwner, t)
  const { SummaryIcon, summaryColor } = getChecksTabSummaryPresentation(overallCounts)
  const canFixBrokenChecks = Boolean((repoId ?? item.repoId) && failedChecks.length > 0)

  const handleRefresh = useCallback(
    async (expectedContextOwner?: GitHubChecksContextOwner) =>
      refreshPRChecks({
        texts: CHECK_REQUEST_TEXTS,
        canUseChecksRepoContext,
        expectedContextOwner,
        committedChecksContextOwnerRef,
        nextChecksRefreshRequestIdRef,
        activeChecksRefreshRequestIdRef,
        setRefreshingOwner,
        setChecksState,
        runtimeHost,
        sourceContext,
        repoId,
        repoPath,
        item: checkOwner,
        headSha: checkOwner.headSha,
        prRepo,
        mountedRef,
        onOwnerUpdated,
        onChecksUpdated
      }),
    [
      canUseChecksRepoContext,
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
    async (failedOnly: boolean) =>
      rerunPRChecks({
        texts: CHECK_REQUEST_TEXTS,
        canUseChecksRepoContext,
        rerunning,
        committedChecksContextOwnerRef,
        setRerunningOwner,
        runtimeHost,
        sourceContext,
        repoId,
        repoPath,
        item: checkOwner,
        headSha: checkOwner.headSha,
        expectedHeadSha: getPRCheckRerunHeadSha(list, checkOwner.headSha),
        prRepo,
        failedOnly,
        mountedRef,
        handleRefresh
      }),
    [
      canUseChecksRepoContext,
      handleRefresh,
      checkOwner,
      list,
      mountedRef,
      prRepo,
      runtimeHost,
      rerunning,
      repoId,
      repoPath,
      sourceContext
    ]
  )

  const requestCheckDetails = useCallback(
    (check: PRCheckDetail, key: string): void => {
      requestPRCheckDetails({
        texts: CHECK_REQUEST_TEXTS,
        canUseChecksRepoContext,
        check,
        key,
        nextCheckDetailsRequestIdRef,
        mountedRef,
        setChecksState,
        runtimeHost,
        sourceContext,
        repoId,
        repoPath,
        item,
        prRepo
      })
    },
    [
      canUseChecksRepoContext,
      item,
      mountedRef,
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

  const startFixChecks = (): void => {
    void fixBrokenPullRequestChecks({
      targetRepoId,
      fixingChecks,
      failedChecks,
      item,
      repoPath,
      prRepo,
      sourceContext,
      list,
      mountedRef,
      setFixingChecks: (fixing: boolean) => {
        setFixingChecks(fixing)
        onFixingChange?.(fixing)
      },
      setFixChecksComposerPrompt
    })
  }
  const consumeFixRequest = useEffectEvent((): void => {
    onFixRequestHandled?.()
    if (canFixBrokenChecks) {
      startFixChecks()
    }
  })
  const fixRequestReady = fixRequested && !loading
  useEffect(() => {
    if (fixRequestReady) {
      consumeFixRequest()
    }
  }, [fixRequestReady])

  const { refreshAction, rerunAction, secondaryActions, actions } = buildChecksToolbar(
    {
      variant,
      canUseChecksRepoContext,
      refreshing,
      rerunning,
      fixingChecks,
      canFixBrokenChecks,
      failedChecksCount: failedChecks.length,
      listLength: list.length,
      holdRerunSlot: loading && list.length === 0,
      onRefresh: () => {
        void handleRefresh()
      },
      onFix: startFixChecks,
      onRerun: (failedOnly) => {
        void handleRerun(failedOnly)
      }
    },
    t
  )

  const compactHeader = (
    <ChecksCompactHeader
      SummaryIcon={SummaryIcon}
      summaryColor={summaryColor}
      summaryLabel={summaryLabel}
      counts={overallCounts}
      showSummary={isCompletePRCheckOwner(checkOwner)}
      summaryLoading={loading && list.length === 0}
      listLength={list.length}
      refreshAction={refreshAction}
      rerunAction={rerunAction}
      secondaryActions={secondaryActions}
    />
  )

  // Why: ChecksTab stays forceMounted on PR pages; mount the fix dialog only when opened so its store subscriptions stay idle.
  const fixChecksAgentDialog =
    fixChecksComposerPrompt !== null ? (
      <ChecksFixDialog
        fixChecksComposerPrompt={fixChecksComposerPrompt}
        setFixChecksComposerPrompt={setFixChecksComposerPrompt}
        targetRepoId={targetRepoId}
        ownerHostId={sourceContext?.hostId}
        item={item}
      />
    ) : null

  const renderCheckRow = (check: PRCheckDetail): React.JSX.Element => {
    const key = getCheckDetailsKey(check)
    return (
      <CheckRow
        key={key}
        check={check}
        variant={variant}
        expanded={expandedCheckKey === key}
        detailsState={detailsByCheckKey[key]}
        onToggle={handleToggleCheckDetails}
        onRetryDetails={requestCheckDetails}
      />
    )
  }

  return (
    <ChecksTabLayouts
      loading={loading}
      listLength={list.length}
      variant={variant}
      compactHeader={compactHeader}
      actions={actions}
      SummaryIcon={SummaryIcon}
      summaryColor={summaryColor}
      summaryLabel={summaryLabel}
      counts={counts}
      summaryPending={overallCounts.pending > 0 && overallCounts.failing === 0}
      owner={checkOwner}
      sorted={sorted}
      renderCheckRow={renderCheckRow}
      fixChecksAgentDialog={fixChecksAgentDialog}
    />
  )
}

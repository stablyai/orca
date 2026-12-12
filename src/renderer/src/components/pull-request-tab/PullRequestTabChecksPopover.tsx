import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  CircleDashed,
  CircleX,
  LoaderCircle,
  RefreshCw,
  Search,
  Wrench
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ChecksList } from '@/components/right-sidebar/checks-panel/presentation/checks-list'
import type { ChecksPanelActiveContentModel } from '@/components/right-sidebar/checks-panel/presentation/active-content-props'
import {
  getBrokenChecks,
  isBrokenCheck
} from '../../../../shared/source-control/checks/pr-checks-fix-prompt'
import {
  getProviderChecksOutcome,
  summarizeProviderChecks
} from '../../../../shared/source-control/checks/provider-check-summary'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { toast } from 'sonner'
import type { PRInfo } from '../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../shared/repository/repo-types'

async function runGitHubPRChecksRerun({
  pr,
  repo,
  failedOnly,
  rerunRequestKey,
  mountedRef,
  stateRequestKeyRef,
  onRefresh,
  setRerunning,
  t
}: {
  pr: PRInfo
  repo: Repo
  failedOnly: boolean
  rerunRequestKey: string
  mountedRef: React.RefObject<boolean>
  stateRequestKeyRef: React.RefObject<string>
  onRefresh: () => Promise<void>
  setRerunning: (value: boolean) => void
  t: Translate
}): Promise<void> {
  setRerunning(true)
  try {
    const host = parseExecutionHostId(getRepoExecutionHostId(repo))
    const params = {
      prNumber: pr.number,
      headSha: pr.headSha,
      failedOnly,
      prRepo: pr.prRepo ?? null
    }
    const result =
      host?.kind === 'runtime'
        ? await callRuntimeRpc<Awaited<ReturnType<typeof window.api.gh.rerunPRChecks>>>(
            { kind: 'environment', environmentId: host.environmentId },
            'github.rerunPRChecks',
            { repo: repo.id, ...params },
            { timeoutMs: 30_000 }
          )
        : await window.api.gh.rerunPRChecks({ repoPath: repo.path, repoId: repo.id, ...params })
    if (!mountedRef.current || stateRequestKeyRef.current !== rerunRequestKey) {
      return
    }
    if (!result.ok) {
      toast.error(codeHostErrorText(result))
      return
    }
    toast.success(
      result.count === 1
        ? t('auto.components.PullRequestPage.5963a6a852', 'Check rerun requested')
        : t('auto.components.PullRequestPage.18f2af42ac', 'Check reruns requested')
    )
    void onRefresh()
  } catch (err) {
    if (mountedRef.current && stateRequestKeyRef.current === rerunRequestKey) {
      toast.error(
        err instanceof Error
          ? err.message
          : t('auto.components.PullRequestPage.788a782bb0', 'Failed to rerun checks')
      )
    }
  } finally {
    if (mountedRef.current) {
      setRerunning(false)
    }
  }
}

export function PullRequestTabChecksPopover({
  model,
  coldChecks
}: {
  model: ChecksPanelActiveContentModel
  coldChecks: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const [search, setSearch] = useState('')
  const [rerunning, setRerunning] = useState(false)
  const mountedRef = useRef(true)
  const stateRequestKeyRef = useRef(model.stateRequestKey)

  useEffect(() => {
    stateRequestKeyRef.current = model.stateRequestKey
  }, [model.stateRequestKey])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const { activeReview, checks, gitLabPipelineCheck, handleRefresh, pr, repo } = model
  const query = search.trim().toLowerCase()
  const filteredChecks = useMemo(
    () => (query ? checks.filter((c) => c.name.toLowerCase().includes(query)) : checks),
    [checks, query]
  )
  const filteredPipelineCheck =
    gitLabPipelineCheck && (!query || gitLabPipelineCheck.name.toLowerCase().includes(query))
      ? gitLabPipelineCheck
      : null
  const brokenCount = useMemo(() => getBrokenChecks(checks).length, [checks])
  const pipelineFailed = gitLabPipelineCheck ? isBrokenCheck(gitLabPipelineCheck) : false
  const summary = useMemo(() => summarizeProviderChecks(checks), [checks])
  const outcome = getProviderChecksOutcome(summary)
  const failingCount = Math.max(0, summary.failed - (summary.cancelled ?? 0))
  const cancelledCount = summary.cancelled ?? 0
  const showTriage =
    pipelineFailed || outcome === 'failure' || outcome === 'cancelled' || outcome === 'pending'
  const canRerun = Boolean(activeReview?.provider === 'github' && pr && repo && checks.length > 0)

  const handleRerun = useCallback(
    (failedOnly: boolean) => {
      if (!pr || !repo || rerunning) {
        return
      }
      void runGitHubPRChecksRerun({
        pr,
        repo,
        failedOnly,
        rerunRequestKey: stateRequestKeyRef.current,
        mountedRef,
        stateRequestKeyRef,
        onRefresh: handleRefresh,
        setRerunning,
        t
      })
    },
    [handleRefresh, pr, repo, rerunning, t]
  )

  if (!activeReview) {
    return null
  }
  const triageKind =
    pipelineFailed || outcome === 'failure'
      ? 'failure'
      : outcome === 'pending'
        ? 'pending'
        : 'cancelled'
  const triageLabel =
    pipelineFailed && gitLabPipelineCheck
      ? t('auto.components.right.sidebar.checks.panel.content.pipelineFailed', '{{name}} failed', {
          name: gitLabPipelineCheck.name
        })
      : triageKind === 'failure'
        ? t(
            'auto.components.right.sidebar.checks.panel.content.failingChecks',
            '{{count}} failing checks',
            { count: failingCount, defaultValue_one: '{{count}} failing check' }
          )
        : triageKind === 'pending'
          ? t(
              'auto.components.right.sidebar.checks.panel.content.pendingChecks',
              '{{count}} checks pending',
              { count: summary.pending, defaultValue_one: '{{count}} check pending' }
            )
          : `${cancelledCount} ${t('auto.components.editor.CheckRunDetailsPanel.91a4c7e2b0', 'Cancelled')}`

  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-1.5 border-b border-border px-2.5 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
          <Search className="size-3.5 shrink-0" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('pullRequestTab.checks.searchPlaceholder', 'Search checks…')}
            aria-label={t('pullRequestTab.checks.searchPlaceholder', 'Search checks…')}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              disabled={model.isRefreshing}
              onClick={() => void handleRefresh()}
              aria-label={t('auto.components.PullRequestPage.5d0f42766d', 'Refresh checks')}
              className="shrink-0"
            >
              <RefreshCw
                className={cn(
                  'size-3.5',
                  (model.isRefreshing || model.checksLoading) && 'animate-spin'
                )}
              />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t('auto.components.PullRequestPage.5d0f42766d', 'Refresh checks')}
          </TooltipContent>
        </Tooltip>
        {canRerun ? (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={rerunning}
                className="shrink-0"
              >
                {rerunning ? (
                  <LoaderCircle className="size-3 animate-spin" />
                ) : (
                  <RefreshCw className="size-3" />
                )}
                {t('auto.components.PullRequestPage.522d9353e1', 'Rerun')}
                <ChevronDown className="size-3 opacity-60" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem
                disabled={brokenCount === 0 || rerunning}
                onSelect={() => void handleRerun(true)}
              >
                <RefreshCw className="size-3.5" />
                {t('checks.rerunUnsuccessful', 'Rerun unsuccessful')}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={rerunning} onSelect={() => void handleRerun(false)}>
                <RefreshCw className="size-3.5" />
                {t('auto.components.PullRequestPage.54cddd1858', 'Rerun all checks')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {(brokenCount > 0 || pipelineFailed) && model.sourceControlAiActionsVisible ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={model.isFixingChecksWithAI || Boolean(model.fixChecksDisabledReason)}
            title={model.fixChecksDisabledReason ?? undefined}
            onClick={() => void model.handleFixChecksWithAI()}
            className="shrink-0"
          >
            {model.isFixingChecksWithAI ? (
              <LoaderCircle className="size-3 animate-spin" />
            ) : (
              <Wrench className="size-3" />
            )}
            {t('auto.components.PullRequestPage.c808db1dd1', 'Fix checks')}
          </Button>
        ) : null}
      </div>

      <div className="scrollbar-sleek max-h-[min(65vh,520px)] overflow-y-auto">
        {showTriage ? (
          <div
            className={cn(
              'mx-2 my-1.5 flex items-center gap-2 rounded-md px-2.5 py-2 text-xs text-foreground',
              triageKind === 'failure'
                ? 'bg-destructive/10'
                : triageKind === 'pending'
                  ? 'bg-status-warning-background'
                  : 'bg-muted/60'
            )}
          >
            {triageKind === 'failure' ? (
              <CircleX className="size-3.5 shrink-0 text-destructive" />
            ) : triageKind === 'pending' ? (
              <LoaderCircle className="size-3.5 shrink-0 animate-spin text-status-warning motion-reduce:animate-none" />
            ) : (
              <CircleDashed className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="font-medium">{triageLabel}</span>
            {triageKind === 'pending' ? (
              <span className="text-muted-foreground">
                · {t('pullRequestTab.checks.refreshesWhileOpen', 'refreshes while open')}
              </span>
            ) : null}
          </div>
        ) : null}
        {query && filteredChecks.length === 0 && !filteredPipelineCheck ? (
          <div className="px-4 py-6 text-center text-xs text-muted-foreground">
            {t('pullRequestTab.checks.noMatches', 'No checks match "{{query}}"', {
              query: search.trim()
            })}
          </div>
        ) : (
          <ChecksList
            checks={filteredChecks}
            pipelineCheck={filteredPipelineCheck}
            checksError={model.manualRefreshError ? null : model.checksError}
            checksLoading={model.checksLoading}
            loadingSkeleton={coldChecks}
            checksRead={model.checksLoaded}
            checkDetailsContextKey={model.stateRequestKey}
            onLoadCheckDetails={model.handleLoadCheckDetails}
            worktreeId={model.activeWorktreeId ?? undefined}
            detailsStickySurface="card"
            unconstrained
            githubRepository={pr?.prRepo ?? null}
            getGitLabProjectRef={model.getGitLabProjectRef}
          />
        )}
      </div>
    </div>
  )
}

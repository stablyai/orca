import React, { useId, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleX,
  ExternalLink,
  LoaderCircle,
  RotateCw
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { SkeletonBar } from '@/components/ui/skeleton-bar'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { classifyCheckOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import { CHECK_COLOR, CHECK_ICON, checkPresentationKey } from './check-presentation'
import { CheckRunDetails } from './check-run-details'
import { CheckRunTime } from './check-run-time'
import { useChecksListState } from '../refresh/use-checks-list-state'
import { callSidebarGitHub } from '../review-data/use-pull-request-sidebar-details'
import type { ChecksPanelActiveContentModel } from './active-content-props'
import { GHOST_TRIGGER, PropertyRow } from './pull-request-property-grid'
import { MetaDivider } from './meta-divider'
import { usePullRequestActionTracker } from '../pull-request-sidebar-telemetry'

const SPIN = 'animate-spin motion-reduce:animate-none'
const FOCUS = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
const VISIBLE_ROWS = 8
const EXT_BTN = `inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground ${FOCUS}`
const isFail = (c: PRCheckDetail) =>
  classifyCheckOutcome(c) === 'failed' && c.conclusion?.toLowerCase() !== 'cancelled'

/** Failed, running, queued, cancelled, skipped, passed. */
function checkRank(c: PRCheckDetail): number {
  if (isFail(c)) {
    return 0
  }
  if (classifyCheckOutcome(c) === 'pending') {
    return c.status === 'in_progress' ? 1 : 2
  }
  const conclusion = c.conclusion?.toLowerCase()
  return conclusion === 'cancelled'
    ? 3
    : conclusion === 'skipped' || conclusion === 'neutral'
      ? 4
      : conclusion === 'success'
        ? 5
        : 6
}

type Model = Omit<ChecksPanelActiveContentModel, 'titleInputRef'>

export function ChecksPropertyRow(p: { model: Model; coldChecks: boolean }) {
  const { model, coldChecks } = p
  const t = useTranslate()
  const trackAction = usePullRequestActionTracker(model.activeReview?.provider)
  const listId = useId()
  const [showAll, setShowAll] = useState(false)
  const [rerunning, setRerunning] = useState(false)
  const err = model.manualRefreshError ? null : model.checksError
  const loading = (!model.checksLoaded && model.checksLoading) || coldChecks
  const list = useChecksListState({
    checks: model.checks,
    pipelineCheck: model.gitLabPipelineCheck,
    checksError: err,
    checksLoading: loading,
    checkDetailsContextKey: model.stateRequestKey,
    onLoadCheckDetails: model.handleLoadCheckDetails,
    worktreeId: model.activeWorktreeId ?? undefined,
    githubRepository: model.pr?.prRepo ?? null,
    getGitLabProjectRef: model.getGitLabProjectRef,
    // Closed until the user opens it, whatever the check states; resets per review (keyed per review).
    initialChecksExpanded: false
  })
  const { checksExpanded: open, setChecksExpanded } = list
  const {
    rows,
    detailsByCheckKey,
    expandedCheckKeys,
    toggleCheckExpanded,
    requestCheckDetails,
    resolvedWorktreeId
  } = list
  const isGH = model.activeReview?.provider === 'github'
  const rerun = () => {
    if (!isGH || !model.repo || !model.pr || rerunning) {
      return
    }
    trackAction('rerun_failed_checks', 'checks_drawer')
    setRerunning(true)
    const { number: prNumber, headSha, prRepo = null } = model.pr
    const okMsg = t('auto.components.PullRequestPage.5963a6a852', 'Check rerun requested')
    const errMsg = t('auto.components.PullRequestPage.788a782bb0', 'Failed to rerun checks')
    const q = { prNumber, headSha, failedOnly: true, prRepo }
    void callSidebarGitHub(model.repo, 'github.rerunPRChecks', q, window.api.gh.rerunPRChecks)
      .then((r) =>
        r.ok
          ? (toast.success(okMsg), model.handleRefresh())
          : void toast.error(codeHostErrorText(r))
      )
      .catch((e: unknown) => toast.error(readIpcErrorDetail(e) ?? errMsg))
      .finally(() => setRerunning(false))
  }
  const pipe = model.gitLabPipelineCheck
  const pipeFail = Boolean(pipe && isFail(pipe))
  const pipeOut = pipe ? classifyCheckOutcome(pipe) : null
  const failed = list.failingCount || (pipeFail ? 1 : 0)
  const pending = list.pendingCount || (pipeOut === 'pending' && !failed ? 1 : 0)
  const passed = list.passingCount || (pipeOut === 'passed' && !rows.length ? 1 : 0)
  const cancelled =
    list.cancelledCount || (pipe && pipeOut === 'failed' && !pipeFail && !rows.length ? 1 : 0)
  const neutral = list.neutralCount || (pipe && pipeOut === 'neutral' && !rows.length ? 1 : 0)
  const ranked = rows
    .map((row) => ({ ...row, rank: checkRank(row.check) }))
    .sort((a, b) => a.rank - b.rank || a.check.name.localeCompare(b.check.name))
  // A GitLab parent pipeline is the provider link above its jobs, so it stays first.
  const allRows = pipe ? [{ key: '__pipeline__', check: pipe, rank: -1 }, ...ranked] : ranked
  const title = t('auto.components.PullRequestPage.94d95cf1f7', 'Checks')
  const [Icon, tone] = failed
    ? [CircleX, CHECK_COLOR.failure]
    : pending
      ? [LoaderCircle, `${CHECK_COLOR.pending} ${SPIN}`]
      : passed
        ? [CircleCheck, CHECK_COLOR.success]
        : [CircleDashed, 'text-muted-foreground']
  const slot = <Icon className={tone} />
  if (!allRows.length) {
    const body =
      loading || (!model.checksLoaded && !err) ? (
        <SkeletonBar tone="muted" className="h-3 w-24" />
      ) : err ? (
        <>
          <span className="text-muted-foreground">
            {t('pullRequestSidebar.checksLoadFailed', "Couldn't load checks")}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => void model.handleRefresh()}
          >
            <RotateCw className="size-3" />
            {t('pullRequestSidebar.retry', 'Retry')}
          </Button>
        </>
      ) : (
        <span className="text-muted-foreground">
          {t('pullRequestSidebar.noChecks', 'No checks')}
        </span>
      )
    return (
      <PropertyRow icon={err ? <CircleDashed /> : slot} label={title}>
        {body}
      </PropertyRow>
    )
  }
  const passLbl = t('pullRequestSidebar.checksPassed', '{{count}} passed', { count: passed })
  const firstBroken = allRows.find((r) => isFail(r.check))
  const oneFail = firstBroken
    ? t('auto.components.right.sidebar.checks.panel.content.pipelineFailed', '{{name}} failed', {
        name: firstBroken.check.name
      })
    : null
  const multiFail = t('sidebar.windowMarker.aggregateFailed', '{{count}} failed', { count: failed })
  const runLbl = t('bots.chats.runningCount', '{{count}} running', { count: pending })
  const lead = failed ? (failed === 1 && oneFail ? oneFail : multiFail) : pending ? runLbl : null
  const fallback = passed
    ? passLbl
    : cancelled
      ? t('pullRequestSidebar.checksCancelled', '{{count}} cancelled', { count: cancelled })
      : neutral
        ? t(
            'auto.components.right.sidebar.checks.panel.content.unresolvedCount',
            '{{count}} unresolved',
            { count: neutral }
          )
        : t('pullRequestSidebar.noChecks', 'No checks')
  const shown = showAll
    ? allRows
    : allRows.filter((row, index) => index < VISIBLE_ROWS || row.rank <= 1)
  const hiddenCount = allRows.length - shown.length
  const openLbl = t(
    'auto.components.right.sidebar.checks.panel.content.0dca6bfab5',
    'Open check details'
  )
  const canRerun = Boolean(failed > 0 && isGH && model.repo && model.pr)
  return (
    <>
      <PropertyRow icon={slot} label={title} className="min-h-7 min-w-0 py-0.5 text-xs">
        <button
          type="button"
          className={cn(GHOST_TRIGGER, 'max-w-[calc(100%+0.75rem)]')}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => {
            if (!open) {
              trackAction('checks_list_expanded', 'checks_drawer')
            }
            setChecksExpanded(!open)
          }}
        >
          <span className="truncate">
            {lead ? (
              <>
                <span className="font-medium text-foreground">{lead}</span>
                {passed > 0 && (
                  <>
                    <MetaDivider />
                    <span className="text-muted-foreground">{passLbl}</span>
                  </>
                )}
              </>
            ) : (
              <span className="text-foreground">{fallback}</span>
            )}
          </span>
          <ChevronDown
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
              open && 'rotate-180'
            )}
          />
        </button>
      </PropertyRow>
      {open && (
        <div
          id={listId}
          className="col-span-2 mt-1 mb-1.5 overflow-hidden rounded-lg border border-border/50 bg-card p-1 text-xs shadow-xs"
        >
          {shown.map((row) => {
            const k = checkPresentationKey(row.check)
            const RIcon = CHECK_ICON[k] ?? CircleDashed
            const isPipe = row.key === '__pipeline__'
            const expanded = !isPipe && expandedCheckKeys.has(row.key)
            const onRow = (e: React.MouseEvent) => {
              if (isPipe) {
                if (row.check.url) {
                  trackAction('open_external', 'checks_drawer')
                  openAppHttpLink(row.check.url, { event: e })
                }
                return
              }
              if (!expanded) {
                trackAction('check_log_expanded', 'checks_drawer')
              }
              toggleCheckExpanded(row)
            }
            return (
              <div key={row.key} className="min-w-0">
                <div
                  className={cn(
                    'flex h-7 items-center gap-2 rounded-md pr-1 pl-2 hover:bg-accent/60',
                    expanded && 'bg-accent/25'
                  )}
                >
                  <button
                    type="button"
                    className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded text-left ${FOCUS}`}
                    aria-expanded={isPipe ? undefined : expanded}
                    onClick={onRow}
                  >
                    <RIcon
                      className={cn(
                        'size-3.5 shrink-0',
                        CHECK_COLOR[k] ?? 'text-muted-foreground',
                        k === 'pending' && SPIN
                      )}
                    />
                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate text-foreground',
                        isFail(row.check) && 'font-medium'
                      )}
                    >
                      {row.check.name}
                    </span>
                    <CheckRunTime check={row.check} variant="duration" />
                  </button>
                  {row.check.url ? (
                    <button
                      type="button"
                      aria-label={openLbl}
                      className={EXT_BTN}
                      onClick={(e) => {
                        trackAction('open_external', 'checks_drawer')
                        openAppHttpLink(row.check.url!, { event: e })
                      }}
                    >
                      <ExternalLink className="size-3" />
                    </button>
                  ) : (
                    <span className="size-5 shrink-0" />
                  )}
                  {isPipe ? (
                    <span className="size-3 shrink-0" />
                  ) : (
                    <ChevronRight
                      className={cn(
                        'size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
                        expanded && 'rotate-90'
                      )}
                    />
                  )}
                </div>
                {expanded && (
                  <CheckRunDetails
                    check={row.check}
                    state={detailsByCheckKey[row.key]}
                    checkDetailsContextKey={model.stateRequestKey}
                    worktreeId={resolvedWorktreeId}
                    getGitLabProjectRef={model.getGitLabProjectRef}
                    githubRepository={model.pr?.prRepo ?? null}
                    onRetry={() => requestCheckDetails(row)}
                  />
                )}
              </div>
            )
          })}
          {(hiddenCount > 0 || canRerun) && (
            <div className="flex flex-wrap items-center gap-1.5 px-1 pt-1">
              {hiddenCount > 0 && (
                <button
                  type="button"
                  className={`h-6 cursor-pointer rounded px-1 text-muted-foreground hover:text-foreground ${FOCUS}`}
                  onClick={() => setShowAll(true)}
                >
                  {t('pullRequestSidebar.showMoreCount', 'Show {{count}} more', {
                    count: hiddenCount
                  })}
                </button>
              )}
              {canRerun && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={rerunning}
                  onClick={rerun}
                >
                  <RotateCw className={cn('size-3', rerunning && SPIN)} />
                  {t('pullRequestSidebar.rerunFailed', 'Rerun failed')}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  )
}

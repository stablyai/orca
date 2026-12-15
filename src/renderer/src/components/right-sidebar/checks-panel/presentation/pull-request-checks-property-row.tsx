import React, { useEffect, useState } from 'react'
import {
  CircleCheck,
  CircleDashed,
  CircleX,
  ChevronRight,
  ExternalLink,
  LoaderCircle,
  RotateCw
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { appStoreActions } from '@/store/actions'
import { classifyCheckOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import { CHECK_COLOR, CHECK_ICON, checkPresentationKey } from './check-presentation'
import { CheckRunTime } from './check-run-time'
import { useChecksListState } from '../refresh/use-checks-list-state'
import { callSidebarGitHub } from '../review-data/use-pull-request-sidebar-details'
import {
  AiBlockerActionButton,
  type PullRequestPrimaryAiAction
} from '../../hosted-review/provider-actions/HostedReviewStateActions'
import type { ChecksPanelActiveContentModel } from './active-content-props'
import type {
  PRCheckDetail,
  PRCheckRunDetails
} from '../../../../../../shared/github/checks/check-types'

const SPIN = 'animate-spin motion-reduce:animate-none'
const FOCUS = 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
const SHELL_BTN = `flex min-h-[34px] w-full items-center gap-2.5 rounded-md px-2 py-1 text-left text-[12.5px] transition-colors ${FOCUS}`

export function PropertyRowShell(p: {
  title?: string
  icon: React.ReactNode
  leading?: React.ReactNode
  summary: React.ReactNode
  expandable?: boolean
  onOpenChange?: (open: boolean) => void
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  const can = p.expandable ?? true
  const chev = cn(
    'size-3.5 shrink-0 text-muted-foreground/70 transition-transform',
    open && 'rotate-90'
  )
  const toggle = can ? () => (setOpen(!open), p.onOpenChange?.(!open)) : undefined
  const btn = { type: 'button' as const, title: p.title, disabled: !can, onClick: toggle }
  const cls = cn(SHELL_BTN, can && 'cursor-pointer hover:bg-accent/40')
  return (
    <div>
      <button {...btn} aria-expanded={can ? open : undefined} className={cls}>
        <span className="flex w-4 shrink-0 items-center justify-center">{p.icon}</span>
        {p.leading}
        <span className="min-w-0 flex-1">{p.summary}</span>
        {can && <ChevronRight className={chev} />}
      </button>
      {open && can && <div className="pb-2.5 pl-[34px] pr-2 pt-0.5 text-xs">{p.children}</div>}
    </div>
  )
}
const EXT_BTN = `shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground focus-visible:opacity-100 can-hover:opacity-0 group-hover/chk:opacity-100 ${FOCUS}`
const ROW_BTN = `flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded text-left ${FOCUS}`
const ROW_CLS =
  'group/chk -mx-1.5 flex min-h-[26px] items-center gap-2 rounded px-1.5 py-0.5 text-xs hover:bg-accent/40'
const LOG_CLS =
  'm-0 mt-1.5 whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 px-2.5 py-1.5 font-mono text-[10.5px] leading-[1.5] text-foreground/90'
const RERUN_BTN = { type: 'button', variant: 'outline', size: 'xs' } as const
const isFail = (c: PRCheckDetail) =>
  classifyCheckOutcome(c) === 'failed' && c.conclusion?.toLowerCase() !== 'cancelled'

function failureTail(d: PRCheckRunDetails | null | undefined): string | null {
  const log = d?.jobs?.find((j) => j.logTail)?.logTail?.trim()
  if (log) {
    return log.split('\n').slice(-4).join('\n')
  }
  const a = d?.annotations?.[0]
  const loc = a?.path ? `${a.path}${a.startLine ? `:${a.startLine}` : ''}\n` : ''
  const raw = a?.message
    ? `${loc}${a.message.trim()}`
    : (d?.summary || d?.title || d?.text || '').trim()
  return raw ? raw.split('\n').slice(0, 4).join('\n') : null
}

type Model = Omit<ChecksPanelActiveContentModel, 'titleInputRef'>

export function ChecksPropertyRow(p: {
  model: Model
  coldChecks: boolean
  fixChecksAction?: PullRequestPrimaryAiAction | null
}) {
  const { model, coldChecks, fixChecksAction } = p
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [rerunning, setRerunning] = useState(false)
  const err = model.manualRefreshError ? null : model.checksError
  const loading = model.checksLoading || coldChecks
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
    initialChecksExpanded: false
  })
  const { rows, detailsByCheckKey, requestCheckDetails, resolvedWorktreeId } = list
  const firstBroken = rows.find((r) => isFail(r.check))
  useEffect(() => {
    if (open && firstBroken && !detailsByCheckKey[firstBroken.key]) {
      requestCheckDetails(firstBroken)
    }
  }, [open, firstBroken, detailsByCheckKey, requestCheckDetails])
  const openEditor = (row: (typeof rows)[number]) => {
    if (!resolvedWorktreeId) {
      return
    }
    const st = detailsByCheckKey[row.key]
    if (!st) {
      requestCheckDetails(row)
    }
    appStoreActions.openCheckRunDetails(resolvedWorktreeId, model.stateRequestKey, row.check, {
      requestId: st?.requestId,
      details: st?.details ?? null,
      loading: st?.loading ?? !st,
      error: st?.error ?? null,
      githubRepository: model.pr?.prRepo ?? null,
      gitlabProjectRef: model.getGitLabProjectRef?.() ?? null
    })
  }
  const isGH = model.activeReview?.provider === 'github'
  const rerun = () => {
    if (!isGH || !model.repo || !model.pr || rerunning) {
      return
    }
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
  const [Icon, tone] = failed
    ? [CircleX, CHECK_COLOR.failure]
    : pending || (loading && !rows.length && !pipe)
      ? [LoaderCircle, `${CHECK_COLOR.pending} ${SPIN}`]
      : passed
        ? [CircleCheck, CHECK_COLOR.success]
        : [CircleDashed, 'text-muted-foreground']
  const passLbl = t('pullRequestSidebar.checksPassed', '{{count}} passed', { count: passed })
  const failName = firstBroken?.check.name ?? (pipeFail ? pipe?.name : null)
  const oneFail = failName
    ? t('auto.components.right.sidebar.checks.panel.content.pipelineFailed', '{{name}} failed', {
        name: failName
      })
    : null
  const multiFail = t('sidebar.windowMarker.aggregateFailed', '{{count}} failed', { count: failed })
  const runLbl = t('bots.chats.runningCount', '{{count}} running', { count: pending })
  const lead = failed ? (failed === 1 && oneFail ? oneFail : multiFail) : pending ? runLbl : null
  const brokenSt = firstBroken ? detailsByCheckKey[firstBroken.key] : undefined
  const tail = failureTail(brokenSt?.details)
  const allRows = pipe ? [{ key: '__pipeline__', check: pipe }, ...rows] : rows
  const openLbl = t(
    'auto.components.right.sidebar.checks.panel.content.0dca6bfab5',
    'Open check details'
  )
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
        : loading || !model.checksLoaded
          ? t('pullRequestSidebar.checksLoading', 'Checking status…')
          : t(
              'auto.components.right.sidebar.checks.panel.content.991f50c7e4',
              'No checks configured'
            )
  const summary =
    err && !allRows.length ? (
      <span className="truncate text-destructive">{err}</span>
    ) : lead ? (
      <span className="truncate">
        <span className="font-medium text-foreground">{lead}</span>
        {passed > 0 && <span className="text-muted-foreground"> · {passLbl}</span>}
      </span>
    ) : (
      <span className={cn('truncate', passed ? 'text-foreground' : 'text-muted-foreground')}>
        {fallback}
      </span>
    )
  const title = t('auto.components.PullRequestPage.94d95cf1f7', 'Checks')
  const logLbl = t('pullRequestSidebar.loadingFailureLog', 'Loading failure output…')
  const canRerun = Boolean(failed > 0 && isGH && model.repo && model.pr)
  return (
    <PropertyRowShell
      title={title}
      icon={<Icon className={cn('size-3.5', tone)} />}
      expandable={allRows.length > 0}
      onOpenChange={setOpen}
      summary={summary}
    >
      <div className="space-y-0.5">
        {allRows.map((row) => {
          const k = checkPresentationKey(row.check)
          const RIcon = CHECK_ICON[k] ?? CircleDashed
          const ic = cn(
            'size-3.5 shrink-0',
            CHECK_COLOR[k] ?? 'text-muted-foreground',
            k === 'pending' && SPIN
          )
          const nc = cn(
            'min-w-0 flex-1 truncate',
            isFail(row.check) ? 'font-medium text-foreground' : 'text-foreground/85'
          )
          const onRow = (e: React.MouseEvent) =>
            row.key === '__pipeline__'
              ? row.check.url && openAppHttpLink(row.check.url, { event: e })
              : openEditor(row)
          const onExt = (e: React.MouseEvent) => (
            e.stopPropagation(),
            openAppHttpLink(row.check.url!, { event: e })
          )
          return (
            <div key={row.key} className={ROW_CLS}>
              <button type="button" className={ROW_BTN} onClick={onRow}>
                <RIcon className={ic} />
                <span className={nc}>{row.check.name}</span>
                <CheckRunTime check={row.check} />
              </button>
              {row.check.url && (
                <button type="button" aria-label={openLbl} className={EXT_BTN} onClick={onExt}>
                  <ExternalLink className="size-3" />
                </button>
              )}
            </div>
          )
        })}
      </div>
      {firstBroken && (tail || brokenSt?.loading) && (
        <pre className={LOG_CLS}>{brokenSt?.loading ? logLbl : tail}</pre>
      )}
      {(canRerun || fixChecksAction) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {canRerun && (
            <Button {...RERUN_BTN} disabled={rerunning} onClick={rerun}>
              <RotateCw className={cn('size-3', rerunning && SPIN)} />
              {t('pullRequestSidebar.rerunFailed', 'Rerun failed')}
            </Button>
          )}
          {fixChecksAction && <AiBlockerActionButton action={fixChecksAction} inline />}
        </div>
      )}
    </PropertyRowShell>
  )
}

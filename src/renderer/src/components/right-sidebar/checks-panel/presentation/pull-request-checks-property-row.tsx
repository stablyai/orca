import React, { useEffect, useState } from 'react'
import {
  CircleCheck,
  CircleDashed,
  CircleX,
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
import { CHECK_COLOR, CHECK_ICON, checkPresentationKey } from './check-presentation'
import { CheckRunTime } from './check-run-time'
import { useChecksListState } from '../refresh/use-checks-list-state'
import { callSidebarGitHub } from '../review-data/use-pull-request-sidebar-details'
import { PropertyRowShell } from './pull-request-properties'
import type { ChecksPanelActiveContentModel } from './active-content-props'
import type { PRCheckRunDetails } from '../../../../../../shared/github/checks/check-types'

const SPIN = 'animate-spin motion-reduce:animate-none'
const FAIL = new Set(['failure', 'timed_out', 'action_required'])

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

export function ChecksPropertyRow({
  model,
  coldChecks
}: {
  model: Omit<ChecksPanelActiveContentModel, 'titleInputRef'>
  coldChecks: boolean
}): React.JSX.Element {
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
    githubRepository: model.pr?.prRepo ?? null,
    getGitLabProjectRef: model.getGitLabProjectRef
  })
  const { rows, passingCount: passed, failingCount: failed, pendingCount: pending } = list
  const firstBroken = rows.find((r) => FAIL.has(checkPresentationKey(r.check)))

  useEffect(() => {
    if (open && firstBroken && !list.detailsByCheckKey[firstBroken.key]) {
      list.requestCheckDetails(firstBroken)
    }
  }, [open, firstBroken, list])

  const openEditor = (row: (typeof rows)[number]) => {
    if (!list.resolvedWorktreeId) {
      return
    }
    const st = list.detailsByCheckKey[row.key]
    if (!st) {
      list.requestCheckDetails(row)
    }
    appStoreActions.openCheckRunDetails(list.resolvedWorktreeId, model.stateRequestKey, row.check, {
      requestId: st?.requestId,
      details: st?.details ?? null,
      loading: st?.loading ?? !st,
      error: st?.error ?? null,
      githubRepository: model.pr?.prRepo ?? null,
      gitlabProjectRef: model.getGitLabProjectRef?.() ?? null
    })
  }
  const rerun = () => {
    if (!model.repo || !model.pr || rerunning) {
      return
    }
    setRerunning(true)
    const { number: prNumber, headSha, prRepo = null } = model.pr
    const okMsg = t('auto.components.PullRequestPage.5963a6a852', 'Check rerun requested')
    const errMsg = t('auto.components.PullRequestPage.788a782bb0', 'Failed to rerun checks')
    void callSidebarGitHub(
      model.repo,
      'github.rerunPRChecks',
      { prNumber, headSha, failedOnly: true, prRepo },
      window.api.gh.rerunPRChecks
    )
      .then((r) =>
        r.ok
          ? (toast.success(okMsg), model.handleRefresh())
          : void toast.error(codeHostErrorText(r))
      )
      .catch((e: unknown) => toast.error(readIpcErrorDetail(e) ?? errMsg))
      .finally(() => setRerunning(false))
  }
  const [Icon, tone] =
    failed > 0
      ? [CircleX, CHECK_COLOR.failure]
      : pending > 0 || (loading && rows.length === 0)
        ? [LoaderCircle, `${CHECK_COLOR.pending} ${SPIN}`]
        : passed > 0
          ? [CircleCheck, CHECK_COLOR.success]
          : [CircleDashed, 'text-muted-foreground']
  const passLbl = t('pullRequestSidebar.checksPassed', '{{count}} passed', { count: passed })
  const lead =
    failed > 0
      ? failed === 1 && firstBroken
        ? t('pullRequestSidebar.singleCheckFailed', '{{name}} failed', {
            name: firstBroken.check.name
          })
        : t('sidebar.windowMarker.aggregateFailed', '{{count}} failed', { count: failed })
      : pending > 0
        ? t('bots.chats.runningCount', '{{count}} running', { count: pending })
        : null
  const brokenSt = firstBroken ? list.detailsByCheckKey[firstBroken.key] : undefined
  const tail = failureTail(brokenSt?.details)
  const allRows = model.gitLabPipelineCheck
    ? [{ key: '__pipeline__', check: model.gitLabPipelineCheck }, ...rows]
    : rows
  const openLbl = t(
    'auto.components.right.sidebar.checks.panel.content.0dca6bfab5',
    'Open check details'
  )
  const emptyLbl =
    loading || !model.checksLoaded
      ? t('pullRequestSidebar.checksLoading', 'Checking status…')
      : t('auto.components.right.sidebar.checks.panel.content.991f50c7e4', 'No checks configured')

  return (
    <PropertyRowShell
      icon={<Icon className={cn('size-3.5', tone)} />}
      expandable={allRows.length > 0}
      onOpenChange={setOpen}
      summary={
        err && rows.length === 0 ? (
          <span className="truncate text-destructive">{err}</span>
        ) : lead ? (
          <span className="truncate">
            <span className="font-medium text-foreground">{lead}</span>
            {passed > 0 && <span className="text-muted-foreground"> · {passLbl}</span>}
          </span>
        ) : (
          <span
            className={cn('truncate', passed > 0 ? 'text-foreground' : 'text-muted-foreground')}
          >
            {passed > 0 ? passLbl : emptyLbl}
          </span>
        )
      }
    >
      <div className="space-y-0.5">
        {allRows.map((row) => {
          const k = checkPresentationKey(row.check)
          const RIcon = CHECK_ICON[k] ?? CircleDashed
          const rowTone = CHECK_COLOR[k] ?? 'text-muted-foreground'
          const nameCls = FAIL.has(k) ? 'font-medium text-foreground' : 'text-foreground/85'
          return (
            <div
              key={row.key}
              className="group/chk -mx-1.5 flex min-h-[26px] items-center gap-2 rounded px-1.5 py-0.5 text-xs hover:bg-accent/40"
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                onClick={(e) =>
                  row.key === '__pipeline__'
                    ? row.check.url && openAppHttpLink(row.check.url, { event: e })
                    : openEditor(row)
                }
              >
                <RIcon className={cn('size-3.5 shrink-0', rowTone, k === 'pending' && SPIN)} />
                <span className={cn('min-w-0 flex-1 truncate', nameCls)}>{row.check.name}</span>
                <CheckRunTime check={row.check} />
              </button>
              {row.check.url && (
                <button
                  type="button"
                  aria-label={openLbl}
                  className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground can-hover:opacity-0 group-hover/chk:opacity-100"
                  onClick={(e) => (
                    e.stopPropagation(),
                    openAppHttpLink(row.check.url!, { event: e })
                  )}
                >
                  <ExternalLink className="size-3" />
                </button>
              )}
            </div>
          )
        })}
      </div>
      {firstBroken && (tail || brokenSt?.loading) && (
        <pre className="m-0 mt-1.5 whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 px-2.5 py-1.5 font-mono text-[10.5px] leading-[1.5] text-foreground/90">
          {brokenSt?.loading
            ? t('pullRequestSidebar.loadingFailureLog', 'Loading failure output…')
            : tail}
        </pre>
      )}
      {failed > 0 && model.repo && model.pr && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="mt-2"
          disabled={rerunning}
          onClick={rerun}
        >
          <RotateCw className={cn('size-3', rerunning && SPIN)} />
          {t('pullRequestSidebar.rerunFailed', 'Rerun failed')}
        </Button>
      )}
    </PropertyRowShell>
  )
}

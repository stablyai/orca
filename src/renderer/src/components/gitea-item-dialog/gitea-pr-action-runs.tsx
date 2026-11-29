import {
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleX,
  ExternalLink,
  LoaderCircle,
  RefreshCw,
  RotateCcw
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type {
  GiteaActionJob,
  GiteaActionRun,
  GiteaActionStatus
} from '../../../../shared/gitea/gitea-action-types'
import { giteaStatusLabel } from './gitea-status-label'
import type { GiteaJobLogState, useGiteaActionRuns } from './use-gitea-action-runs'

const STATUS_ICON: Record<GiteaActionStatus, React.JSX.Element> = {
  success: <CircleCheck className="size-4 text-status-success" />,
  failure: <CircleX className="size-4 text-destructive" />,
  cancelled: <CircleMinus className="size-4 text-muted-foreground" />,
  skipped: <CircleMinus className="size-4 text-muted-foreground" />,
  running: <LoaderCircle className="size-4 animate-spin text-status-warning" />,
  pending: <CircleDashed className="size-4 text-muted-foreground" />
}

const isFinished = (status: GiteaActionStatus): boolean =>
  status !== 'running' && status !== 'pending'

type ActionRunsModel = ReturnType<typeof useGiteaActionRuns>

function OpenLink({ url, label }: { url?: string; label: string }): React.JSX.Element | null {
  if (!url) {
    return null
  }
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      onClick={(event) => openAppHttpLink(url, { event })}
      aria-label={label}
      title={label}
    >
      <ExternalLink className="size-3" />
    </Button>
  )
}

function JobLog({ state }: { state?: GiteaJobLogState }): React.JSX.Element {
  const t = useTranslate()
  if (!state || state.status === 'loading') {
    return (
      <div className="flex items-center gap-2 px-2.5 py-3 text-xs text-muted-foreground">
        <LoaderCircle className="size-3.5 animate-spin" />
        {t('auto.components.gitea.pr.actions.runs.loadingLog', 'Loading log')}
      </div>
    )
  }
  if (state.status === 'error') {
    return <div className="px-2.5 py-3 text-xs text-destructive">{state.error}</div>
  }
  return (
    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words px-2.5 py-2 font-mono text-[11px] leading-4 text-foreground scrollbar-sleek">
      {state.truncated
        ? `${t('auto.components.gitea.pr.actions.runs.truncatedLog', '… earlier output omitted')}\n`
        : null}
      {state.log.trim()
        ? state.log
        : t('auto.components.gitea.pr.actions.runs.emptyLog', 'No log output.')}
    </pre>
  )
}

function JobRow({
  run,
  job,
  model
}: {
  run: GiteaActionRun
  job: GiteaActionJob
  model: ActionRunsModel
}): React.JSX.Element {
  const t = useTranslate()
  const expanded = model.expandedJobId === job.id
  const rerunning = model.rerunning === `job:${job.id}`
  return (
    <div>
      <div className="flex items-center gap-2 py-1 pl-6 pr-1 text-sm hover:bg-muted/40">
        <span className="shrink-0">{STATUS_ICON[job.status]}</span>
        <button
          type="button"
          onClick={() => void model.toggleLog(job)}
          aria-expanded={expanded}
          className="min-w-0 flex-1 truncate text-left text-foreground"
        >
          {job.name}
        </button>
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {giteaStatusLabel(job.status)}
        </span>
        {isFinished(job.status) ? (
          <Button
            variant="ghost"
            size="xs"
            disabled={model.rerunning !== null}
            onClick={() => void model.rerun(run.id, job.id)}
          >
            {rerunning ? <LoaderCircle className="size-3 animate-spin" /> : null}
            {t('auto.components.gitea.pr.actions.runs.rerunJob', 'Re-run')}
          </Button>
        ) : null}
        <OpenLink
          url={job.htmlUrl}
          label={t('auto.components.gitea.pr.actions.runs.openJob', 'Open job in Gitea')}
        />
      </div>
      {expanded ? (
        <div className="mb-2 ml-6 mr-1 rounded-md border border-border/50 bg-muted/20">
          <JobLog state={model.logs[job.id]} />
        </div>
      ) : null}
    </div>
  )
}

/** Workflow runs for the PR head, with job logs and re-run; hidden on servers without Actions. */
export function GiteaPrActionRuns({ model }: { model: ActionRunsModel }): React.JSX.Element | null {
  const t = useTranslate()
  const { runs } = model
  if (runs.status === 'loading') {
    return (
      <p className="px-1 py-2 text-sm text-muted-foreground">
        {t('auto.components.gitea.pr.actions.runs.loading', 'Loading workflow runs…')}
      </p>
    )
  }
  if (runs.status === 'error') {
    return (
      <div className="flex items-center gap-2 px-1 py-2 text-sm text-destructive">
        {t('auto.components.gitea.pr.actions.runs.failed', 'Failed to load workflow runs.')}
        <Button variant="outline" size="xs" onClick={() => void model.reload()}>
          {t('auto.components.gitea.pr.actions.runs.retry', 'Retry')}
        </Button>
      </div>
    )
  }
  if (!runs.result.available || runs.result.runs.length === 0) {
    return null
  }
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between px-1">
        <h3 className="text-xs font-medium text-muted-foreground">
          {t('auto.components.gitea.pr.actions.runs.heading', 'Workflow runs')}
        </h3>
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={() => void model.reload()}
          aria-label={t('auto.components.gitea.pr.actions.runs.refresh', 'Refresh workflow runs')}
        >
          <RefreshCw className="size-3" />
        </Button>
      </div>
      {runs.result.runs.map((run) => (
        <div
          key={run.id}
          className="rounded-md border border-border/50 bg-background/60 px-2 py-1.5"
        >
          <div className="flex items-center gap-2 pr-1 text-sm">
            <span className="shrink-0">{STATUS_ICON[run.status]}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-foreground">{run.title}</span>
              {run.workflow ? (
                <span className="block truncate text-xs text-muted-foreground">{run.workflow}</span>
              ) : null}
            </span>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {giteaStatusLabel(run.status)}
            </span>
            {isFinished(run.status) ? (
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={model.rerunning !== null}
                onClick={() => void model.rerun(run.id)}
                aria-label={t('auto.components.gitea.pr.actions.runs.rerunAll', 'Re-run all jobs')}
                title={t('auto.components.gitea.pr.actions.runs.rerunAll', 'Re-run all jobs')}
              >
                {model.rerunning === `run:${run.id}` ? (
                  <LoaderCircle className="size-3 animate-spin" />
                ) : (
                  <RotateCcw className="size-3" />
                )}
              </Button>
            ) : null}
            <OpenLink
              url={run.htmlUrl}
              label={t('auto.components.gitea.pr.actions.runs.openRun', 'Open run in Gitea')}
            />
          </div>
          {run.jobs.map((job) => (
            <JobRow key={job.id} run={run} job={job} model={model} />
          ))}
        </div>
      ))}
    </section>
  )
}

import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { CheckCircle2, CircleAlert, CircleDot, CircleX, ExternalLink } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { GiteaPRCheck } from '../../../../shared/gitea/gitea-types'
import { useTranslate } from '@/i18n/use-translate'
import { giteaStatusLabel } from './gitea-status-label'
import type { GiteaIssueScope } from '@/store/slices/gitea/gitea'
import { GiteaPrActionRuns } from './gitea-pr-action-runs'
import { useGiteaActionRuns } from './use-gitea-action-runs'

function stateIcon(state: GiteaPRCheck['state']): React.JSX.Element {
  switch (state) {
    case 'success':
      return <CheckCircle2 className="size-4 text-status-success" />
    case 'failure':
    case 'error':
      return <CircleX className="size-4 text-destructive" />
    case 'warning':
      return <CircleAlert className="size-4 text-status-warning" />
    case 'pending':
      return <CircleDot className="size-4 text-muted-foreground" />
  }
}

/** Gitea Actions also reports each job as a commit status; drop those the runs list already shows. */
function statusesOutsideRuns(checks: GiteaPRCheck[], runUrls: string[]): GiteaPRCheck[] {
  return checks.filter(
    (check) =>
      !check.targetUrl ||
      !runUrls.some((url) => check.targetUrl === url || check.targetUrl?.startsWith(`${url}/`))
  )
}

export function GiteaPrChecks({
  checks: allChecks,
  scope,
  headSha
}: {
  checks: GiteaPRCheck[] | null
  scope: GiteaIssueScope
  headSha: string
}): React.JSX.Element {
  const t = useTranslate()
  const actionRuns = useGiteaActionRuns(
    scope,
    headSha,
    t('auto.components.gitea.pr.actions.runs.rerunFailed', 'Failed to re-run.')
  )
  const runs = actionRuns.runs.status === 'ready' ? actionRuns.runs.result.runs : []
  const runUrls = runs.flatMap((run) => (run.htmlUrl ? [run.htmlUrl] : []))
  const checks = allChecks && statusesOutsideRuns(allChecks, runUrls)
  return (
    <div className="flex flex-col gap-3 px-3 py-3">
      <GiteaPrActionRuns model={actionRuns} />
      <GiteaPrStatusList checks={checks} hasRuns={runs.length > 0} />
    </div>
  )
}

function GiteaPrStatusList({
  checks,
  hasRuns
}: {
  checks: GiteaPRCheck[] | null
  hasRuns: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (checks === null) {
    return (
      <p className="px-1 py-3 text-sm text-muted-foreground">
        {t('auto.components.gitea.pr.checks.loading', 'Loading status checks…')}
      </p>
    )
  }
  if (checks.length === 0) {
    return hasRuns ? null : (
      <p className="px-1 py-3 text-sm text-muted-foreground">
        {t('auto.components.gitea.pr.checks.bed82a55cd', 'No status checks reported for this PR.')}
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-1">
      {checks.map((check) => (
        <div
          key={check.context}
          className="flex items-center gap-2 rounded-md border border-border/50 bg-background/60 px-3 py-2"
        >
          <span className="shrink-0">{stateIcon(check.state)}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm text-foreground">{check.context}</span>
            {check.description ? (
              <span className="block truncate text-xs text-muted-foreground">
                {check.description}
              </span>
            ) : null}
          </span>
          <span className={cn('shrink-0 text-[11px] text-muted-foreground')}>
            {giteaStatusLabel(check.state)}
          </span>
          {check.targetUrl ? (
            <button
              type="button"
              onClick={(event) => check.targetUrl && openAppHttpLink(check.targetUrl, { event })}
              aria-label={t('auto.components.gitea.pr.checks.448c6113a4', 'Open check details')}
              className="shrink-0 rounded p-1 text-muted-foreground/60 transition-colors hover:text-foreground"
            >
              <ExternalLink className="size-3.5" />
            </button>
          ) : null}
        </div>
      ))}
    </div>
  )
}

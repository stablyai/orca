import React from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import {
  CheckAnnotationRow,
  CheckJobRow,
  CheckOutputCard,
  renderCheckDetailsLoading
} from '@/components/github/pr-check-details-parts'
import type { CheckDetailsLoadState } from '@/components/github/github-checks-tab-state'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { getCheckConclusion } from '@/components/github/pr-check-counts'
import {
  formatCheckTimestamp,
  getKeyedCheckAnnotations,
  getKeyedCheckJobs,
  getCheckDetailsKey,
  getCheckStatusLabel
} from '@/components/github/pr-check-presentation'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export function ChecksTabCheckDetails({
  check,
  state,
  onRetry
}: {
  check: PRCheckDetail
  state: CheckDetailsLoadState | undefined
  onRetry: (check: PRCheckDetail, key: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const details = state?.details
  const openUrl = details?.detailsUrl ?? details?.url ?? check.url
  const startedAt = formatCheckTimestamp(details?.startedAt, intlLocale)
  const completedAt = formatCheckTimestamp(details?.completedAt, intlLocale)
  const detailsStatusCheck: PRCheckDetail = {
    ...check,
    status: (details?.status as PRCheckDetail['status'] | undefined) ?? check.status,
    conclusion: (details?.conclusion as PRCheckDetail['conclusion'] | undefined) ?? check.conclusion
  }
  const hasOutput = Boolean(details?.title || details?.summary || details?.text)
  const hasAnnotations = (details?.annotations.length ?? 0) > 0
  const hasJobs = (details?.jobs.length ?? 0) > 0

  return (
    <div className="mx-2 mb-2 mt-1 min-w-0 rounded-md border border-border/50 bg-muted/20 px-3 py-2">
      {state?.loading && !state.error ? (
        renderCheckDetailsLoading(
          t('auto.components.GitHubItemDialog.934d87ab96', 'Loading check details…')
        )
      ) : (
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span>
              {t('auto.components.GitHubItemDialog.9c3ba11a05', 'Status:')}{' '}
              {details ? getCheckStatusLabel(detailsStatusCheck, t) : getCheckStatusLabel(check, t)}
            </span>
            {startedAt && (
              <span>
                {t('auto.components.GitHubItemDialog.4812814bc8', 'Started')} {startedAt}
              </span>
            )}
            {completedAt && (
              <span>
                {t('auto.components.GitHubItemDialog.0f478f5efa', 'Completed')} {completedAt}
              </span>
            )}
            {check.checkRunId && (
              <span className="font-mono">
                {t('auto.components.GitHubItemDialog.485609c4f2', 'check #')}
                {check.checkRunId}
              </span>
            )}
          </div>

          {state?.error && (
            <div role="alert" className="flex min-w-0 items-center justify-between gap-2">
              <span className="min-w-0 flex-1 break-words text-[12px] text-destructive">
                {state.error}
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="shrink-0"
                disabled={state.loading}
                aria-busy={state.loading}
                onClick={() => onRetry(check, getCheckDetailsKey(check))}
              >
                <RefreshCw className={cn('size-3', state.loading && 'animate-spin')} />
                {state.loading
                  ? t('githubChecks.retrying', 'Retrying…')
                  : t('auto.components.GitHubItemDialog.dcb3c546fe', 'Retry')}
              </Button>
            </div>
          )}

          {hasOutput && details && <CheckOutputCard details={details} />}

          {hasAnnotations && (
            <div className="min-w-0 rounded-md border border-border/40 bg-background/70">
              <div className="border-b border-border/40 px-2.5 py-1.5 text-[11px] font-medium text-foreground">
                {t('auto.components.GitHubItemDialog.96d8f36798', 'Annotations')}
              </div>
              <div className="flex flex-col">
                {getKeyedCheckAnnotations(details!.annotations).map(
                  ({ item: annotation, key }, index) => (
                    <CheckAnnotationRow
                      key={key}
                      annotation={annotation}
                      pathLabel={
                        annotation.path ??
                        t('auto.components.GitHubItemDialog.7d42606f66', 'Annotation')
                      }
                      divided={index > 0}
                    />
                  )
                )}
              </div>
            </div>
          )}

          {hasJobs && (
            <div className="min-w-0 rounded-md border border-border/40 bg-background/70">
              <div className="border-b border-border/40 px-2.5 py-1.5 text-[11px] font-medium text-foreground">
                {t('auto.components.GitHubItemDialog.08d072664d', 'Jobs')}
              </div>
              <div className="flex flex-col">
                {getKeyedCheckJobs(details!.jobs).map(({ item: job, key }, index) => (
                  <CheckJobRow
                    key={key}
                    job={job}
                    statusLabel={
                      job.conclusion ??
                      job.status ??
                      t('auto.components.GitHubItemDialog.773ff70035', 'unknown')
                    }
                    divided={index > 0}
                  />
                ))}
              </div>
            </div>
          )}

          {!state?.error && !hasOutput && !hasAnnotations && !hasJobs && (
            <div className="text-[12px] text-muted-foreground">
              {getCheckConclusion(check) === 'action_required'
                ? t(
                    'auto.components.GitHubItemDialog.checkActionRequiredHint',
                    'Needs a manual action on GitHub (e.g. approving the run) to unblock merging.'
                  )
                : t(
                    'auto.components.GitHubItemDialog.744197c84d',
                    'No inline output is available for this check.'
                  )}
            </div>
          )}

          {openUrl && (
            <div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-7 gap-1 px-2 text-[11px]"
                onClick={(event) => openAppHttpLink(openUrl, { event })}
              >
                {t('auto.components.GitHubItemDialog.checkOpenInBrowser', 'Open in browser')}
                <ExternalLink className="size-3" />
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

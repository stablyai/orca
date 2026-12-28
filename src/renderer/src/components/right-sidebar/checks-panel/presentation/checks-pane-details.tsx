import { ExternalLink, PanelRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import { resolveStepOutcome } from '#shared/source-control/checks/pr-check-step-status'
import type { CheckDetailsLoadState } from './check-details-model'
import { CheckRunAnnotationsSection } from './check-run-annotations-section'
import { CheckRunJobsSection } from './check-run-jobs-section'
import { CheckRunMetadata } from './check-run-metadata'
import { CheckRunOutputSection } from './check-run-output-section'

// The sections are shared with the old Checks list, so this page's larger type is set from here.
const PAGE_TYPE =
  '[&_.text-2xs]:text-[13px] [&_.text-2xs]:leading-5 [&_.text-xs:not(pre)]:text-[13px] [&_.text-xs:not(pre)]:leading-5 [&_.text-3xs]:text-[13px] [&_.text-3xs]:leading-5 [&_.text-3xs]:tracking-normal [&_.text-3xs]:normal-case [&_.uppercase]:text-foreground [&_.font-mono:not(pre)]:font-sans [&_pre]:wrap-anywhere'

export function PaneSkeletonBar({ className }: { className: string }): React.JSX.Element {
  return (
    <span
      className={cn(
        'block h-2.5 rounded bg-muted-foreground/20 dark:bg-muted-foreground/15',
        className
      )}
    />
  )
}

export function ChecksPaneDetails({
  check,
  state,
  providerName,
  onViewFull,
  onRetry
}: {
  check: PRCheckDetail
  state: CheckDetailsLoadState | undefined
  providerName: string
  onViewFull?: () => void
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const details = state?.details
  const { url } = check
  const loading = state?.loading === true && !state.error
  const current: PRCheckDetail = {
    ...check,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status labels fall back for any value a host sends.
    status: (details?.status as PRCheckDetail['status'] | undefined) ?? check.status,
    conclusion: details?.status
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: conclusion labels fall back for any value a host sends.
        (details.conclusion as PRCheckDetail['conclusion'])
      : check.conclusion
  }
  const jobs = details?.jobs.length ? (
    <CheckRunJobsSection key="jobs" check={check} jobs={details.jobs} />
  ) : null
  const annotations = details?.annotations.length ? (
    <CheckRunAnnotationsSection key="annotations" annotations={details.annotations} />
  ) : null
  const output =
    details && (details.title || details.summary || details.text) ? (
      <CheckRunOutputSection key="output" details={details} />
    ) : null
  const openLabel = t('pullRequestSidebar.openOnProvider', 'Open on {{provider}}', {
    provider: providerName
  })
  return (
    <div className="px-3 pt-2 pb-4 pl-9 text-[13px] leading-5 text-muted-foreground">
      <p className="mb-2 font-medium wrap-anywhere text-foreground">{check.name}</p>
      {loading ? (
        <div
          role="status"
          aria-label={t(
            'auto.components.right.sidebar.checks.panel.content.1f2b980522',
            'Loading check details…'
          )}
          className="flex flex-col gap-2.5 py-1"
        >
          <PaneSkeletonBar className="w-2/5" />
          <PaneSkeletonBar className="w-4/5" />
          <PaneSkeletonBar className="w-3/5" />
        </div>
      ) : (
        <div className={`flex min-w-0 flex-col gap-3 ${PAGE_TYPE}`}>
          <CheckRunMetadata
            check={current}
            startedAt={details?.startedAt}
            completedAt={details?.completedAt}
          />
          {state?.error ? (
            <p role="alert" className="wrap-anywhere">
              {state.error}{' '}
              <Button
                type="button"
                variant="link-quiet"
                size="inlineInherit"
                aria-disabled={state.loading || undefined}
                onClick={onRetry}
              >
                {state.loading
                  ? t('githubChecks.retrying', 'Retrying…')
                  : t('common.retry', 'Retry')}
              </Button>
            </p>
          ) : null}
          {resolveStepOutcome(details ?? check) === 'failure'
            ? [jobs, output, annotations]
            : [output, annotations, jobs]}
          {!state?.error && !jobs && !output && !annotations ? (
            <p>
              {check.conclusion === 'action_required'
                ? t(
                    'auto.components.right.sidebar.checks.panel.content.actionRequiredHint',
                    'Needs a manual action on GitHub (e.g. approving the run) to unblock merging.'
                  )
                : t(
                    'auto.components.right.sidebar.checks.panel.content.e15a8b77ef',
                    'No inline details are available for this check.'
                  )}
            </p>
          ) : null}
        </div>
      )}
      <div className="mt-3 flex items-center gap-1">
        {onViewFull ? (
          <Button type="button" variant="outline" size="toolbar" onClick={onViewFull}>
            <PanelRight className="size-3.5" />
            {t(
              'auto.components.right.sidebar.checks.panel.content.e4e3af15ee',
              'View full details'
            )}
          </Button>
        ) : null}
        {url ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                aria-label={openLabel}
                onClick={(event) => openAppHttpLink(url, { event })}
              >
                <ExternalLink />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{openLabel}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </div>
  )
}

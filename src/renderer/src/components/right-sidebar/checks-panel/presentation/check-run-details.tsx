import React from 'react'
import { LoaderCircle, PanelRight, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import type { GitLabProjectRef } from '../../../../../../shared/gitlab/gitlab-types'
import type {
  PRCheckDetail,
  PRCheckRunDetails
} from '../../../../../../shared/github/checks/check-types'
import type { GitHubRepositoryIdentity } from '../../../../../../shared/github/repositories/repository-identity'
import { useTranslate } from '@/i18n/use-translate'
import { resolveStepOutcome } from '../../../../../../shared/source-control/checks/pr-check-step-status'
import {
  type CheckDetailsLoadState,
  type CheckDetailsStickySurface,
  getCheckDetailsStickySurfaceClass
} from './check-details-model'
import { getCheckConclusion } from '../../../../../../shared/source-control/checks/pr-check-status-label'
import { appStoreActions } from '@/store/actions'
import { CheckRunAnnotationsSection } from './check-run-annotations-section'
import { CheckRunJobsSection } from './check-run-jobs-section'
import { CheckRunMetadata } from './check-run-metadata'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'

function ViewFullCheckDetailsButton({
  onClick,
  label
}: {
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
  label: string
}): React.JSX.Element {
  return (
    <Button type="button" variant="outline" size="xs" className="shrink-0" onClick={onClick}>
      <PanelRight className="size-3" />
      {label}
    </Button>
  )
}

export function CheckRunDetails({
  check,
  state,
  checkDetailsContextKey,
  worktreeId,
  detailsStickySurface = 'sidebar',
  getGitLabProjectRef,
  githubRepository,
  onRetry
}: {
  check: PRCheckDetail
  state: CheckDetailsLoadState | undefined
  checkDetailsContextKey: string
  worktreeId: string | null
  detailsStickySurface?: CheckDetailsStickySurface
  /** Read the asynchronously filled ref on demand; a render-time value can be stale. */
  getGitLabProjectRef?: () => GitLabProjectRef | null
  githubRepository?: GitHubRepositoryIdentity | null
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const openCheckRunDetails = appStoreActions.openCheckRunDetails
  const details = state?.details
  const detailsStatusCheck: PRCheckDetail = {
    ...check,
    status: (details?.status as PRCheckDetail['status'] | undefined) ?? check.status,
    conclusion: (details?.conclusion as PRCheckDetail['conclusion'] | undefined) ?? check.conclusion
  }
  const hasOutput = Boolean(details?.title || details?.summary || details?.text)
  const hasAnnotations = (details?.annotations.length ?? 0) > 0
  const hasJobs = (details?.jobs.length ?? 0) > 0
  const jobsSection =
    details && hasJobs ? <CheckRunJobsSection key="jobs" check={check} jobs={details.jobs} /> : null
  const annotationsSection =
    details && hasAnnotations ? (
      <CheckRunAnnotationsSection key="annotations" annotations={details.annotations} />
    ) : null
  const outputSection =
    details && hasOutput ? <CheckRunOutputSection key="output" details={details} /> : null
  const fullDetailsLabel = t(
    'auto.components.right.sidebar.checks.panel.content.e4e3af15ee',
    'View full details'
  )

  const openFullDetailsTab = (): void => {
    if (!worktreeId) {
      return
    }
    openCheckRunDetails(worktreeId, checkDetailsContextKey, check, {
      requestId: state?.requestId,
      details: state?.details ?? null,
      loading: state?.loading ?? false,
      error: state?.error ?? null,
      githubRepository: githubRepository ?? null,
      gitlabProjectRef: getGitLabProjectRef?.() ?? null
    })
  }

  const handleOpenFullDetails = (event: React.MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    openFullDetailsTab()
  }

  return (
    <div className="mb-1 ml-[26px] mr-3 min-w-0 border-l border-border pl-3">
      {worktreeId && (
        // Keep the action reachable while scrolling long annotations and output.
        <div
          className={cn(
            'sticky top-0 z-10 -ml-3 flex min-w-0 items-center gap-2 border-b border-border/60 py-1 pl-3 backdrop-blur-sm',
            getCheckDetailsStickySurfaceClass(detailsStickySurface)
          )}
        >
          <span className="min-w-0 flex-1 truncate text-2xs font-medium text-foreground">
            {check.name}
          </span>
          <ViewFullCheckDetailsButton label={fullDetailsLabel} onClick={handleOpenFullDetails} />
        </div>
      )}
      {state?.loading && !state.error ? (
        <div role="status" aria-live="polite" className="flex min-w-0 flex-col gap-2 py-1.5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" />
            {t(
              'auto.components.right.sidebar.checks.panel.content.1f2b980522',
              'Loading check details…'
            )}
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-2.5 py-1.5">
          <CheckRunMetadata
            check={detailsStatusCheck}
            startedAt={details?.startedAt}
            completedAt={details?.completedAt}
          />

          {state?.error && (
            <div role="alert" className="flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1 break-words text-xs text-destructive">
                {state.error}
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="shrink-0"
                disabled={state.loading}
                aria-busy={state.loading}
                onClick={onRetry}
              >
                <RefreshCw className={cn('size-3', state.loading && 'animate-spin')} />
                {state.loading
                  ? t('githubChecks.retrying', 'Retrying…')
                  : t('auto.components.right.sidebar.checks.panel.content.dcb3c546fe', 'Retry')}
              </Button>
            </div>
          )}

          {resolveStepOutcome(details ?? check) === 'failure'
            ? [jobsSection, outputSection, annotationsSection]
            : [outputSection, annotationsSection, jobsSection]}

          {!state?.error && !hasOutput && !hasAnnotations && !hasJobs && (
            <div className="text-xs text-muted-foreground">
              {getCheckConclusion(detailsStatusCheck) === 'action_required'
                ? t(
                    'auto.components.right.sidebar.checks.panel.content.actionRequiredHint',
                    'Needs a manual action on GitHub (e.g. approving the run) to unblock merging.'
                  )
                : t(
                    'auto.components.right.sidebar.checks.panel.content.e15a8b77ef',
                    'No inline details are available for this check.'
                  )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function CheckRunOutputSection({
  details: { title, summary, text }
}: {
  details: Pick<PRCheckRunDetails, 'title' | 'summary' | 'text'>
}): React.JSX.Element {
  return (
    <div className="min-w-0">
      {title && <div className="mb-1 text-xs font-medium text-foreground">{title}</div>}
      {summary && (
        <CommentMarkdown
          content={summary}
          variant="document"
          className="min-w-0 max-w-full overflow-hidden break-words text-xs leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full"
        />
      )}
      {text && (
        <CommentMarkdown
          content={text}
          variant="document"
          className="mt-2 min-w-0 max-w-full overflow-hidden break-words text-xs leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full"
        />
      )}
    </div>
  )
}

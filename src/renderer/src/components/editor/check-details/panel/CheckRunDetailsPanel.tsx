import React from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type * as GitHubChecks from '#shared/github/checks/check-types'
import { isFailedCheckState } from '#shared/source-control/checks/pr-check-step-status'
import { useTranslate } from '@/i18n/use-translate'
import { useCheckRunDetailsFixWithAI } from '../actions/check-run-details-fix-with-ai'
import { CheckRunAnnotations } from './CheckRunAnnotations'
import { CheckRunDetailsHeader } from './CheckRunDetailsHeader'
import { CheckRunJobs } from './CheckRunJobs'
import { CheckRunOutput } from './CheckRunOutput'
import type { CheckStatusLike } from './check-run-status-label'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useCheckDetailsReadingPosition } from '../reading/use-check-details-reading-position'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export function CheckRunDetailsPanel({
  check,
  details,
  loading,
  error,
  openUrl,
  worktreeId,
  onRefresh,
  tabId,
  viewStateScopeId,
  contextKey
}: {
  check: GitHubChecks.PRCheckDetail
  details: GitHubChecks.PRCheckRunDetails | null
  loading: boolean
  error: string | null
  openUrl: string | null | undefined
  worktreeId: string | null
  onRefresh?: () => void
  tabId?: string
  viewStateScopeId?: string
  contextKey?: string
}): React.JSX.Element {
  const t = useTranslate()
  // It reads the host's platform without subscribing, so it must run on every draw of the panel.
  const aiFix = useCheckRunDetailsFixWithAI({ worktreeId, check, details })
  const { ref: readingRef, owner: positionOwner } = useCheckDetailsReadingPosition(
    tabId,
    viewStateScopeId,
    contextKey
  )
  const [showProgress, setShowProgress] = React.useState(false)
  React.useEffect(() => {
    if (!loading) {
      return
    }
    const timer = window.setTimeout(() => setShowProgress(true), 200)
    return () => {
      window.clearTimeout(timer)
      setShowProgress(false)
    }
  }, [loading, tabId, viewStateScopeId, contextKey])
  const refreshing = loading && showProgress
  const detailsStatusCheck: CheckStatusLike = {
    ...check,
    status: details?.status ?? check.status,
    conclusion: details?.conclusion ?? check.conclusion
  }
  const failedJobs =
    details?.jobs.filter((job) => {
      const state = job.conclusion ?? job.status
      return isFailedCheckState(state)
    }) ?? []
  const jobs = details?.jobs ?? []
  const hasOutput = Boolean(details?.title || details?.summary || details?.text)
  const hasAnnotations = (details?.annotations.length ?? 0) > 0
  const hasJobs = jobs.length > 0

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor-surface">
      <CheckRunDetailsHeader
        check={check}
        details={details}
        statusCheck={detailsStatusCheck}
        loading={loading}
        showProgress={refreshing}
        aiFix={aiFix}
        worktreeId={worktreeId}
        onRefresh={onRefresh}
      />

      <div className="h-12 shrink-0 overflow-y-auto px-5 py-2 scrollbar-sleek">
        {error ? (
          <div role="alert" className="break-words text-xs text-destructive">
            {error}
          </div>
        ) : refreshing ? (
          <div
            role="status"
            aria-live="polite"
            className="break-words text-xs text-muted-foreground"
          >
            {t('githubChecks.refreshingDetails', 'Refreshing check details…')}
          </div>
        ) : null}
      </div>
      <div
        ref={readingRef}
        data-editor-viewer-focus=""
        tabIndex={-1}
        aria-busy={loading}
        className="min-h-0 flex-1 overflow-y-auto px-5 py-4 scrollbar-sleek"
      >
        {loading && !details ? (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 py-4 text-sm text-muted-foreground"
          >
            <LoadingSpinner className="size-4" />
            {t('auto.components.editor.CheckRunDetailsPanel.1f2b980522', 'Loading check details…')}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {(isFailedCheckState(detailsStatusCheck.conclusion)
              ? ['jobs', 'output', 'annotations']
              : ['output', 'annotations', 'jobs']
            ).map((section) => {
              if (section === 'jobs') {
                return hasJobs ? (
                  <CheckRunJobs
                    key="jobs"
                    check={check}
                    jobs={jobs}
                    hasFailedJobs={failedJobs.length > 0}
                    positionOwner={positionOwner}
                  />
                ) : null
              }
              if (section === 'annotations') {
                return hasAnnotations ? (
                  <CheckRunAnnotations
                    key="annotations"
                    annotations={details!.annotations}
                    worktreeId={worktreeId}
                  />
                ) : null
              }
              return hasOutput ? <CheckRunOutput key="output" details={details!} /> : null
            })}

            {!error && !hasOutput && !hasAnnotations && !hasJobs && (
              <div className="text-sm text-muted-foreground">
                {t(
                  'auto.components.editor.CheckRunDetailsPanel.07eccfa397',
                  'No details are available for this check.'
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {openUrl && (
        <div className="flex justify-end border-t border-border px-5 py-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={(event) => openAppHttpLink(openUrl, { worktreeId, event })}
          >
            {t('auto.components.editor.CheckRunDetailsPanel.a916648574', 'Open details')}
            <ExternalLink className="size-3.5" />
          </Button>
        </div>
      )}
    </div>
  )
}

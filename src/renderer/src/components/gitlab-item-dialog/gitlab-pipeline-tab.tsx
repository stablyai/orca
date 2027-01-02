import { CircleDashed, ExternalLink, LoaderCircle } from 'lucide-react'
import { TabsContent } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import { PipelineJobRow } from './gitlab-item-dialog-parts'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import type { GitLabPipelineJobs } from './use-gitlab-pipeline-jobs'
import { gitLabPipelineToPRCheck } from '#shared/source-control/checks/gitlab/gitlab-pipeline-checks'
import { getCheckStatusLabel } from '@/components/github/pr-check-presentation'
import {
  CHECK_COLOR,
  CHECK_ICON
} from '@/components/right-sidebar/checks-panel/presentation/check-presentation'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'

type Props = {
  item: GitLabWorkItem
  state: GitLabItemDialogState
  pipelineJobs: GitLabPipelineJobs
}

export function GitLabPipelineTab({ item, state, pipelineJobs }: Props) {
  const t = useTranslate()
  if (item.type !== 'mr') {
    return null
  }
  const { details, error, loading } = state
  const { expandedJobId, jobTraceById, retryingJobId } = pipelineJobs
  const pipelineCheck = details?.pipeline
    ? gitLabPipelineToPRCheck(
        details.pipeline,
        t('auto.components.GitLabItemDialog.02cbe2de44', 'Pipeline')
      )
    : null
  const PipelineIcon = CHECK_ICON[pipelineCheck?.conclusion ?? 'neutral'] ?? CircleDashed
  return (
    <TabsContent value="pipeline" className="mt-0">
      {loading && !details ? (
        <div className="flex items-center justify-center py-12">
          <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <div className="space-y-3">
          {pipelineCheck && (
            <div className="flex items-center gap-2 text-sm">
              <PipelineIcon
                className={`size-4 shrink-0 ${CHECK_COLOR[pipelineCheck.conclusion ?? 'neutral']}`}
              />
              {pipelineCheck.url ? (
                <a
                  href={pipelineCheck.url}
                  onClick={openAppHttpLinkFromAnchor}
                  className="flex min-w-0 items-center gap-1 text-foreground hover:text-muted-foreground"
                >
                  <span className="truncate">{pipelineCheck.name}</span>
                  <ExternalLink className="size-3 shrink-0" />
                </a>
              ) : (
                <span>{pipelineCheck.name}</span>
              )}
              <span className="text-muted-foreground">{getCheckStatusLabel(pipelineCheck, t)}</span>
            </div>
          )}
          {details?.pipelineJobs?.length ? (
            <div className="space-y-1">
              {details.pipelineJobs.map((job) => (
                <PipelineJobRow
                  // Every trigger job has id 0.
                  key={job.id || `trigger-${job.pipelineId}-${job.name}`}
                  job={job}
                  expanded={expandedJobId === job.id}
                  traceState={jobTraceById[job.id]}
                  retrying={retryingJobId === job.id}
                  onToggleTrace={(row) => void pipelineJobs.handleToggleJobTrace(row)}
                  onRetry={(row) => void pipelineJobs.handleRetryJob(row)}
                />
              ))}
            </div>
          ) : !pipelineCheck && !(error && !details) ? (
            <p className="text-sm text-muted-foreground">
              {t('auto.components.GitLabItemDialog.f11e3e7675', 'No pipeline runs for this MR.')}
            </p>
          ) : null}
        </div>
      )}
    </TabsContent>
  )
}

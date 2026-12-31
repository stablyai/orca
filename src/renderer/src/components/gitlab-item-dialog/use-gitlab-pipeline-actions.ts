import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { GitLabPipelineJob, GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import { showGitLabMutationError, type JobTraceState } from './gitlab-item-dialog-parts'
import type { GitLabDialogRepoSelector } from './gitlab-item-dialog-types'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

export function useGitLabPipelineActions(
  item: GitLabWorkItem | null,
  repoSelector: GitLabDialogRepoSelector | null,
  state: GitLabItemDialogState,
  handleRefresh: () => void
) {
  const {
    claimDetailsOwner,
    details,
    expandedJobId,
    jobTraceById,
    mountedRef,
    setDetails,
    setExpandedJobId,
    setJobTraceById,
    setRetryingJobId
  } = state
  const handleToggleJobTrace = useCallback(
    async (job: GitLabPipelineJob): Promise<void> => {
      if (expandedJobId === job.id) {
        setExpandedJobId(null)
        return
      }
      setExpandedJobId(job.id)
      const saved = jobTraceById[job.id]
      // Only a log read after the job finished is complete; a rerun can keep the job id.
      const savedIsComplete =
        saved?.trace && saved.finishedAt && saved.finishedAt === job.finishedAt
      if (!repoSelector || !item || savedIsComplete) {
        return
      }
      const load: JobTraceState = { loading: true }
      setJobTraceById((current) => ({ ...current, [job.id]: load }))
      // Drops a late reply once a newer load or another item replaced this one.
      const finishLoad = (next: JobTraceState): void =>
        setJobTraceById((current) =>
          current[job.id] === load ? { ...current, [job.id]: next } : current
        )
      try {
        const result = await gitLabApiFor(repoSelector).jobTrace({
          ...repoSelector,
          jobId: job.id,
          projectRef: job.projectRef ?? details?.item.projectRef ?? item.projectRef ?? null
        })
        if (!mountedRef.current) {
          return
        }
        finishLoad(
          result.ok
            ? {
                loading: false,
                trace: result.trace,
                traceHeadCode: result.traceHeadCode,
                finishedAt: job.finishedAt
              }
            : { loading: false, error: codeHostErrorText(result) }
        )
      } catch (error) {
        if (mountedRef.current) {
          finishLoad({
            loading: false,
            error: readIpcErrorDetail(error) ?? String(error)
          })
        }
      }
    },
    [
      details?.item.projectRef,
      expandedJobId,
      item,
      jobTraceById,
      mountedRef,
      repoSelector,
      setExpandedJobId,
      setJobTraceById
    ]
  )

  const handleRetryJob = useCallback(
    async (job: GitLabPipelineJob): Promise<void> => {
      if (!repoSelector || !item) {
        return
      }
      setRetryingJobId(job.id)
      const { ownsSession, stillOnSameItem } = claimDetailsOwner()
      try {
        const result = await gitLabApiFor(repoSelector).retryJob({
          ...repoSelector,
          jobId: job.id,
          projectRef: job.projectRef ?? details?.item.projectRef ?? item.projectRef ?? null
        })
        if (result.ok && stillOnSameItem()) {
          handleRefresh()
        }
        if (!ownsSession()) {
          return
        }
        if (result.ok) {
          toast.success(
            translate('auto.components.GitLabItemDialog.f7cb495a12', 'Retried {{value0}}', {
              value0: job.name
            })
          )
          const retriedJob = result.job
          if (retriedJob) {
            setDetails((current) =>
              current
                ? {
                    ...current,
                    pipelineJobs: (current.pipelineJobs ?? []).map((existing) =>
                      existing.id === job.id ? retriedJob : existing
                    )
                  }
                : current
            )
          }
        } else {
          toast.error(codeHostErrorText(result))
        }
      } catch (error) {
        if (mountedRef.current) {
          showGitLabMutationError(error)
        }
      } finally {
        if (ownsSession()) {
          setRetryingJobId(null)
        }
      }
    },
    [
      claimDetailsOwner,
      details?.item.projectRef,
      handleRefresh,
      item,
      mountedRef,
      repoSelector,
      setDetails,
      setRetryingJobId
    ]
  )

  return { handleRetryJob, handleToggleJobTrace }
}

export type GitLabPipelineActions = ReturnType<typeof useGitLabPipelineActions>

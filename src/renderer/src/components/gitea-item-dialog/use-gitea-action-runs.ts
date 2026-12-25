import { useCallback, useEffect, useRef, useState } from 'react'
import { errorMessage } from '../../../../shared/errors/error-message'
import { giteaApiFor } from '@/runtime/repository-gitea/gitea-owner-api'
import type { GiteaIssueScope } from '@/store/slices/gitea/gitea'
import type {
  GiteaActionJob,
  GiteaActionRunsResult
} from '../../../../shared/gitea/gitea-action-types'
import { runGiteaMutation } from './gitea-mutation'
import { scoped } from './gitea-pr-request-scope'

export type GiteaActionRunsState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; result: GiteaActionRunsResult }

export type GiteaJobLogState =
  | { status: 'loading' }
  | { status: 'error'; error: string }
  | { status: 'ready'; log: string; truncated: boolean }

/** The PR head's Actions runs, plus job-log and re-run state for the Checks tab. */
export function useGiteaActionRuns(
  scope: GiteaIssueScope,
  headSha: string,
  rerunFailedMessage: string
) {
  const [runs, setRuns] = useState<GiteaActionRunsState>({ status: 'loading' })
  const [expandedJobId, setExpandedJobId] = useState<number | null>(null)
  const [logs, setLogs] = useState<Record<number, GiteaJobLogState>>({})
  // `run:<id>` or `job:<id>` while that re-run request is in flight.
  const [rerunning, setRerunning] = useState<string | null>(null)
  const readRef = useRef(0)
  const logReadRef = useRef(0)

  const reload = useCallback(async (): Promise<void> => {
    readRef.current += 1
    const readId = readRef.current
    if (!headSha) {
      setRuns({ status: 'ready', result: { available: false, runs: [] } })
      return
    }
    setRuns((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }))
    try {
      const result = await giteaApiFor(scope).actionRuns(scoped(scope, { headSha }))
      if (readId === readRef.current) {
        setRuns({ status: 'ready', result })
      }
    } catch {
      if (readId === readRef.current) {
        setRuns({ status: 'error' })
      }
    }
  }, [headSha, scope])

  useEffect(() => {
    void reload()
    return () => {
      readRef.current += 1
    }
  }, [reload])

  const toggleLog = useCallback(
    async (job: GiteaActionJob): Promise<void> => {
      if (expandedJobId === job.id) {
        setExpandedJobId(null)
        return
      }
      setExpandedJobId(job.id)
      // Re-read on every expand: a running job's log keeps growing.
      logReadRef.current += 1
      const readId = logReadRef.current
      setLogs((prev) => ({ ...prev, [job.id]: prev[job.id] ?? { status: 'loading' } }))
      const next: GiteaJobLogState = await giteaApiFor(scope)
        .actionJobLog(scoped(scope, { jobId: job.id }))
        .then(
          (result) =>
            result.ok
              ? { status: 'ready' as const, log: result.log, truncated: result.truncated }
              : { status: 'error' as const, error: result.error },
          (error: unknown) => ({
            status: 'error' as const,
            error: errorMessage(error)
          })
        )
      if (readId === logReadRef.current) {
        setLogs((prev) => ({ ...prev, [job.id]: next }))
      }
    },
    [expandedJobId, scope]
  )

  const rerun = useCallback(
    async (runId: number, jobId?: number): Promise<void> => {
      setRerunning(jobId === undefined ? `run:${runId}` : `job:${jobId}`)
      const ok = await runGiteaMutation(
        () => giteaApiFor(scope).actionRerun(scoped(scope, { runId, jobId })),
        rerunFailedMessage
      )
      if (ok) {
        await reload()
      }
      setRerunning(null)
    },
    [reload, rerunFailedMessage, scope]
  )

  return { runs, reload, expandedJobId, logs, toggleLog, rerun, rerunning }
}

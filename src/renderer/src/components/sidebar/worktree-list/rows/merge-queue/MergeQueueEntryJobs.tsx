import React, { useEffect, useRef, useState } from 'react'
import { Circle, CircleCheck, CircleMinus, CircleX, ExternalLink, Loader2 } from 'lucide-react'
import { CheckJobLogTail } from '@/components/right-sidebar/checks-panel/logs/check-job-log-tail'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Repo } from '#shared/repository/repo-types'
import type { PRCheckJob } from '#shared/github/checks/check-types'
import type { HostedMergeQueueJob } from '#shared/source-control/merge-queue/hosted-merge-queue-types'

const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'action_required'])

function JobIcon({ job }: { job: HostedMergeQueueJob }): React.JSX.Element {
  if (job.status === 'in_progress') {
    return (
      <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
    )
  }
  if (job.status === 'queued') {
    return <Circle className="size-3 shrink-0 text-muted-foreground" />
  }
  if (job.conclusion === 'success') {
    return <CircleCheck className="size-3 shrink-0 text-status-success" />
  }
  if (job.conclusion && FAILED.has(job.conclusion)) {
    return <CircleX className="size-3 shrink-0 text-destructive" />
  }
  return <CircleMinus className="size-3 shrink-0 text-muted-foreground" />
}

function jobMinutes(job: HostedMergeQueueJob): number | null {
  if (!job.startedAt) {
    return null
  }
  const end = job.completedAt ? Date.parse(job.completedAt) : Date.now()
  const ms = end - Date.parse(job.startedAt)
  return Number.isFinite(ms) && ms >= 0 ? Math.max(1, Math.round(ms / 60_000)) : null
}

function hasUnfinished(jobs: HostedMergeQueueJob[]): boolean {
  return jobs.length === 0 || jobs.some((job) => job.status !== 'completed')
}

/** CI jobs of the commit the queue tests for one entry; a failed job opens its log excerpt. */
export function MergeQueueEntryJobs({
  repo,
  sha,
  pollKey
}: {
  repo: Repo
  sha: string
  /** Changes on each queue read, so unfinished jobs are read again while expanded. */
  pollKey: number
}): React.JSX.Element {
  const t = useTranslate()
  // null while loading; 'failed' when the read failed, which differs from no jobs yet.
  const [jobs, setJobs] = useState<HostedMergeQueueJob[] | 'failed' | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [opened, setOpened] = useState<{ key: string; log: PRCheckJob | null | 'loading' } | null>(
    null
  )

  useEffect(() => {
    let live = true
    setJobs(null)
    void window.api.mergeQueue
      ?.jobs({ repoPath: repo.path, repoId: repo.id, sha })
      .then((next) => live && setJobs(Array.isArray(next) ? next : 'failed'))
      .catch(() => live && setJobs('failed'))
    return () => {
      live = false
    }
  }, [repo.id, repo.path, sha, attempt])

  const jobsRef = useRef(jobs)
  useEffect(() => {
    jobsRef.current = jobs
  }, [jobs])
  const lastPollKey = useRef(pollKey)
  useEffect(() => {
    if (lastPollKey.current === pollKey) {
      return
    }
    lastPollKey.current = pollKey
    const current = jobsRef.current
    if (!Array.isArray(current) || !hasUnfinished(current)) {
      return
    }
    let live = true
    // Refresh in place: keep the shown jobs if this read fails.
    void window.api.mergeQueue
      ?.jobs({ repoPath: repo.path, repoId: repo.id, sha })
      .then((next) => live && Array.isArray(next) && setJobs(next))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [pollKey, repo.id, repo.path, sha])

  const openLog = (job: HostedMergeQueueJob, key: string): void => {
    if (opened?.key === key) {
      setOpened(null)
      return
    }
    setOpened({ key, log: 'loading' })
    void window.api.gh
      .prCheckDetails({
        repoPath: repo.path,
        repoId: repo.id,
        checkRunId: job.checkRunId,
        workflowRunId: job.workflowRunId,
        checkName: job.name,
        url: job.url
      })
      .then((details) => {
        const log = details?.jobs.find((candidate) => candidate.logTail) ?? details?.jobs[0] ?? null
        setOpened((current) => (current?.key === key ? { key, log } : current))
      })
      .catch(() => setOpened((current) => (current?.key === key ? { key, log: null } : current)))
  }

  if (jobs === null) {
    return (
      <div className="flex items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
        {t('mergeQueue.loadingJobs', 'Loading jobs…')}
      </div>
    )
  }
  if (jobs === 'failed') {
    return (
      <div className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground">
        {t('mergeQueue.jobsFailed', "Couldn't load jobs.")}
        <button
          type="button"
          className="rounded-sm text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
          onClick={() => setAttempt((count) => count + 1)}
        >
          {t('mergeQueue.retry', 'Retry')}
        </button>
      </div>
    )
  }
  if (jobs.length === 0) {
    return (
      <div className="px-2 py-1 text-xs text-muted-foreground">
        {t('mergeQueue.noJobs', 'No jobs reported yet.')}
      </div>
    )
  }
  return (
    <ul className="flex flex-col py-0.5">
      {jobs.map((job) => {
        const key = String(job.checkRunId ?? `${job.name}|${job.url ?? ''}`)
        const failed = job.conclusion !== null && FAILED.has(job.conclusion)
        const minutes = jobMinutes(job)
        return (
          <li key={key} className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5 px-2 py-0.5 text-xs">
              <JobIcon job={job} />
              <button
                type="button"
                disabled={!failed}
                onClick={() => openLog(job, key)}
                className={cn(
                  'min-w-0 flex-1 truncate text-left',
                  failed ? 'cursor-pointer hover:underline' : 'cursor-default'
                )}
              >
                {job.name}
              </button>
              {minutes !== null && (
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {t('mergeQueue.jobMinutes', '{{count}}m', { count: minutes })}
                </span>
              )}
              {job.url && (
                <button
                  type="button"
                  aria-label={t('mergeQueue.openOnGitHub', 'Open on GitHub')}
                  title={t('mergeQueue.openOnGitHub', 'Open on GitHub')}
                  onClick={() => openAppHttpLink(job.url!)}
                  className="shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
                >
                  <ExternalLink className="size-3" />
                </button>
              )}
            </div>
            {opened?.key === key && (
              <div className="px-2 pb-1">
                {opened.log === 'loading' ? (
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
                    {t('mergeQueue.loadingLog', 'Loading log…')}
                  </div>
                ) : opened.log ? (
                  <CheckJobLogTail job={opened.log} surface="sidebar" jobIdentity={key} />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t('mergeQueue.noLog', 'No log excerpt available.')}
                  </p>
                )}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

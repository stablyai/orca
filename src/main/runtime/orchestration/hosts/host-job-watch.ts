import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  getHostJob,
  listOpenHostJobs,
  noteHostJobError,
  updateHostJob,
  type StoredHostJob
} from '../db/hosts/host-job-store'
import type { HostJobState } from '#shared/orchestration/hosts/host-job-contract'
import { readHostLeases } from './host-lease-states'
import { recheckHostLease } from './host-liveness-hooks'
import { noteRoomFreed } from './host-placement-wait'
import { endJobSeed } from './host-job-seed-state'

import { JobHostChangedError, jobTerminalCalls } from './host-job-terminal'

let jobEnded: ((jobId: string) => void) | null = null

/** Called once per job when it settles (e.g. to revoke its gateway token). */
export function onHostJobEnded(listener: ((jobId: string) => void) | null): void {
  jobEnded = listener
}

// One wait on the host at a time, renewed until the job ends.
const WAIT_SLICE_MS = 10 * 60_000
const RETRY_MIN_MS = 15_000
const RETRY_MAX_MS = 5 * 60_000
const JOB_MAIL_SENDER = 'orca:jobs'

/** What one try to move a job on came to: settled, still going fine, or a failure to back off from. */
export type JobStep = 'settled' | 'ongoing' | 'failed'

/** Creates (or adopts) a starting job's terminal; owned by the job module. */
export type JobLaunch = (runtime: OrcaRuntimeService, job: StoredHostJob) => Promise<JobStep>

function errorText(error: unknown): string {
  return errorMessage(error)
}

function errorCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return typeof error.code === 'string' ? error.code : null
  }
  return error instanceof Error ? error.message : null
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref?.())
}

/** Tells whoever started the job that it ended, as worker_done tells a coordinator. */
function mailJobEnd(runtime: OrcaRuntimeService, jobId: string): void {
  const job = getHostJob(runtime.parts.orchestration.getOrchestrationDb(), jobId)
  if (!job?.notifyTo) {
    return
  }
  const how =
    job.state === 'exited' ? `exited ${job.exitCode ?? '?'}` : `${job.state}: ${job.error ?? ''}`
  runtime.parts.orchestration.getOrchestrationDb().messages.insertMessage({
    from: JOB_MAIL_SENDER,
    to: job.notifyTo,
    type: 'status',
    subject: `job ${job.jobId} ${how} on ${job.hostName}`,
    body: `${job.command}\nRead it with: orca orchestration job-show --job ${job.jobId} --lines 200`
  })
  runtime.parts.mail.notifyMessageArrived(job.notifyTo, 'status')
}

/** Settles a job and, when this call was the one that ended it, mails its starter. */
export function settleHostJob(
  runtime: OrcaRuntimeService,
  jobId: string,
  change: { state: HostJobState; exitCode?: number | null; error?: string }
): void {
  // A settled job's clone no longer widens the host's gateway scope.
  endJobSeed(jobId)
  if (updateHostJob(runtime.parts.orchestration.getOrchestrationDb(), jobId, change)) {
    mailJobEnd(runtime, jobId)
    jobEnded?.(jobId)
    noteRoomFreed()
  }
}

/** The job's host is gone for it: lost or left. */
export function hostGoneReason(runtime: OrcaRuntimeService, job: StoredHostJob): string | null {
  const lease = readHostLeases(runtime).get(job.environmentId)
  return lease && (lease.state === 'lost' || lease.state === 'left')
    ? `${job.hostName} is ${lease.state}`
    : null
}

/** Liveness saw the job's host under another incarnation than the one its terminal was made in. */
function leaseSaysRestarted(runtime: OrcaRuntimeService, job: StoredHostJob): boolean {
  const incarnation = readHostLeases(runtime).get(job.environmentId)?.hostIncarnation ?? null
  return job.hostIncarnation !== null && incarnation !== null && incarnation !== job.hostIncarnation
}

/**
 * Asks the host whether the job's terminal is really gone: a lease can lag a recreated pod. Not gone
 * while the host still runs the job's incarnation, or while the terminal still runs there (the
 * job then takes the host's current incarnation). Null when the host did not answer.
 */
async function terminalGoneOnHost(
  runtime: OrcaRuntimeService,
  job: StoredHostJob,
  terminal: string
): Promise<boolean | null> {
  const calls = jobTerminalCalls(runtime, job)
  try {
    const current = await calls.incarnation()
    if (current === null || current === job.hostIncarnation) {
      recheckHostLease(runtime, job.environmentId)
      return false
    }
    const exit = await calls.waitExit(terminal, 1).catch((error: unknown) => {
      if (errorCode(error) === 'timeout') {
        return { exited: false }
      }
      throw error
    })
    if (exit.exited) {
      return true
    }
    updateHostJob(runtime.parts.orchestration.getOrchestrationDb(), job.jobId, {
      state: 'running',
      hostIncarnation: current
    })
    return false
  } catch (error) {
    if (error instanceof JobHostChangedError || errorCode(error) === 'terminal_not_found') {
      return true
    }
    noteHostJobError(runtime.parts.orchestration.getOrchestrationDb(), job.jobId, errorText(error))
    return null
  }
}

/** Waits once on a running job (up to waitMs) and records what it learned. */
export async function checkHostJob(
  runtime: OrcaRuntimeService,
  job: StoredHostJob,
  waitMs: number
): Promise<JobStep> {
  if (job.state !== 'running' || !job.terminal) {
    return job.state === 'starting' ? 'failed' : 'settled'
  }
  const gone = hostGoneReason(runtime, job)
  if (gone) {
    settleHostJob(runtime, job.jobId, { state: 'lost', error: gone })
    return 'settled'
  }
  if (leaseSaysRestarted(runtime, job)) {
    const restarted = await terminalGoneOnHost(runtime, job, job.terminal)
    if (restarted === null) {
      return 'failed'
    }
    if (restarted) {
      settleHostJob(runtime, job.jobId, {
        state: 'lost',
        error: `${job.hostName} restarted; its terminals are gone`
      })
      return 'settled'
    }
  }
  if (job.hostIncarnation === null) {
    // Asked of the host: a lease can still hold the incarnation before a pod was recreated.
    const incarnation = await jobTerminalCalls(runtime, job)
      .incarnation()
      .catch(() => null)
    if (incarnation) {
      updateHostJob(runtime.parts.orchestration.getOrchestrationDb(), job.jobId, {
        state: 'running',
        hostIncarnation: incarnation
      })
    }
  }
  try {
    const exit = await jobTerminalCalls(runtime, job).waitExit(job.terminal, Math.max(1, waitMs))
    if (!exit.exited) {
      return 'ongoing'
    }
    settleHostJob(runtime, job.jobId, { state: 'exited', exitCode: exit.exitCode })
    return 'settled'
  } catch (error) {
    // A wait that ran its full time is no failure: the job is still running.
    if (errorCode(error) === 'timeout') {
      return 'ongoing'
    }
    if (error instanceof JobHostChangedError || errorCode(error) === 'terminal_not_found') {
      settleHostJob(runtime, job.jobId, { state: 'lost', error: errorText(error) })
      return 'settled'
    }
    noteHostJobError(runtime.parts.orchestration.getOrchestrationDb(), job.jobId, errorText(error))
    return 'failed'
  }
}

const followed = new Set<string>()

/**
 * Follows an open job until it settles: a starting job is launched again (its create is keyed by
 * the job ID, so it never runs twice), a running one is waited on. Every failed try backs off.
 */
export function followHostJob(runtime: OrcaRuntimeService, jobId: string, launch: JobLaunch): void {
  if (followed.has(jobId)) {
    return
  }
  followed.add(jobId)
  void (async () => {
    let retryMs = RETRY_MIN_MS
    for (;;) {
      const job = getHostJob(runtime.parts.orchestration.getOrchestrationDb(), jobId)
      if (!job || (job.state !== 'starting' && job.state !== 'running')) {
        return
      }
      const step =
        job.state === 'starting'
          ? await launch(runtime, job)
          : await checkHostJob(runtime, job, WAIT_SLICE_MS)
      if (step === 'failed') {
        await pause(retryMs)
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS)
      } else {
        retryMs = RETRY_MIN_MS
      }
    }
  })()
    .catch((error) => console.warn('[orchestration] Job follow failed:', error))
    .finally(() => followed.delete(jobId))
}

/**
 * Brings open jobs up to date and follows each one not followed yet (after a restart, every open
 * job). A running one is checked now first, so a job that ended while nobody watched frees its
 * host before placement counts it.
 */
export async function reconcileHostJobs(runtime: OrcaRuntimeService, launch: JobLaunch) {
  const open = listOpenHostJobs(runtime.parts.orchestration.getOrchestrationDb()).filter(
    (job) => !followed.has(job.jobId)
  )
  await Promise.all(
    open.map(async (job) => {
      await (job.state === 'starting' ? launch(runtime, job) : checkHostJob(runtime, job, 1))
      followHostJob(runtime, job.jobId, launch)
    })
  )
}

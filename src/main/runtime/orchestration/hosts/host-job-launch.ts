import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { getStoredHost } from '../db/hosts/host-registry-store'
import {
  claimHostJobSend,
  getHostJob,
  noteHostJobError,
  releaseHostJobSend,
  updateHostJob,
  type StoredHostJob
} from '../db/hosts/host-job-store'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import { JobHostChangedError, jobShellCommand, jobTerminalCalls } from './host-job-terminal'
import { hostGoneReason, settleHostJob, type JobStep } from './host-job-watch'
import {
  failedBeforeSending,
  serverNeverAnswered
} from '../federation/remote-owned/remote-owned-answers'
import { ensureHostLeases } from './host-liveness-hooks'
import { listRegisteredHosts } from './host-registry'
import { jobGatewayEnv } from './credential-gateway/gateway-job-env'
import { seedJobWorktree } from './host-job-seed'
import { endJobSeed } from './host-job-seed-state'

function errorText(error: unknown): string {
  return errorMessage(error)
}

/** The host's OS, asking it when the registry has no facts yet: sh is only assumed where known. */
export async function hostOs(
  runtime: OrcaRuntimeService,
  environmentId: string
): Promise<string | null> {
  if (environmentId === COORDINATOR_HOST_ID) {
    return process.platform
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const known = getStoredHost(db, environmentId)?.facts?.os
  if (known) {
    return known
  }
  await listRegisteredHosts(runtime, { refresh: 'stale' })
  return getStoredHost(db, environmentId)?.facts?.os ?? null
}

/** Why a host's platform is unknown: its facts probe failed, or it never reported one. */
export async function unknownHostOsReason(
  runtime: OrcaRuntimeService,
  environmentId: string
): Promise<string> {
  const [host] = await listRegisteredHosts(runtime, { refresh: 'always', only: environmentId })
    .then((hosts) => hosts.filter((h) => h.environmentId === environmentId))
    .catch(() => [])
  return host?.probeError ? `it did not answer (${host.probeError})` : 'it reported no platform'
}

// Jobs whose create this process is sending now; only their owner may record its outcome.
const sending = new Map<string, Promise<JobStep>>()

/**
 * Creates the job's terminal. A create is sent at most once per job: the sender claims it in this
 * process and in the DB (create_sent 0 -> 1). A sent job with no live sender here (a restart before
 * its answer was recorded) settles as uncertain, since the command may have run and ended there.
 * Only a send that provably never left is tried again. The host is checked (left, lost, re-paired)
 * right before the send.
 */
export async function launchHostJob(
  runtime: OrcaRuntimeService,
  known: StoredHostJob
): Promise<JobStep> {
  // Another caller waits on the send in flight: an at-once answer let a follower spin on
  // microtasks and starve the event loop, so the send's own answer never arrived.
  const inFlight = sending.get(known.jobId)
  if (inFlight) {
    return inFlight
  }
  const send = sendJobCreate(runtime, known.jobId).finally(() => sending.delete(known.jobId))
  sending.set(known.jobId, send)
  return send
}

async function sendJobCreate(runtime: OrcaRuntimeService, jobId: string): Promise<JobStep> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const orphaned = (job: StoredHostJob): JobStep => {
    settleHostJob(runtime, job.jobId, {
      state: 'uncertain',
      error: `Its start on ${job.hostName} was sent but never confirmed; check the host's terminals before starting it again.`
    })
    return 'settled'
  }
  const before = getHostJob(db, jobId)
  if (!before || before.state !== 'starting') {
    endJobSeed(jobId)
    return 'settled'
  }
  if (before.createSent) {
    return orphaned(before)
  }
  const command = jobShellCommand(before.command, await hostOs(runtime, before.environmentId))
  const job = getHostJob(db, jobId)
  if (!job || job.state !== 'starting') {
    return 'settled'
  }
  if (command === null) {
    settleHostJob(runtime, jobId, { state: 'failed', error: `${job.hostName} has no known sh.` })
    return 'settled'
  }
  const gone = hostGoneReason(runtime, job)
  if (gone) {
    settleHostJob(runtime, jobId, { state: 'lost', error: gone })
    return 'settled'
  }
  // A pool pod placed without the job's worktree clones the job's repo first.
  const unseeded = await seedJobWorktree(runtime, jobId)
  if (unseeded !== null) {
    settleHostJob(runtime, jobId, { state: 'failed', error: unseeded })
    return 'settled'
  }
  if (getHostJob(db, jobId)?.state !== 'starting') {
    return 'settled'
  }
  if (!claimHostJobSend(db, jobId)) {
    return orphaned(job)
  }
  try {
    const env = job.environmentId === COORDINATOR_HOST_ID ? null : await jobGatewayEnv(runtime, job)
    const calls = jobTerminalCalls(runtime, job)
    const terminal = await calls.create({
      worktree: job.worktree,
      command,
      title: `job: ${job.command}`.slice(0, 60),
      jobId,
      ...(env ? { env } : {})
    })
    // The host's own answer: the lease can still hold a recreated pod's old incarnation.
    const hostIncarnation = await calls.incarnation().catch(() => null)
    updateHostJob(db, jobId, { state: 'running', terminal, hostIncarnation })
    ensureHostLeases(runtime)
    return 'ongoing'
  } catch (error) {
    return settleFailedCreate(runtime, job, error)
  }
}

/** A failed create: unsent is retried, answered is failed, anything else is uncertain. */
function settleFailedCreate(
  runtime: OrcaRuntimeService,
  job: StoredHostJob,
  error: unknown
): JobStep {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (error instanceof JobHostChangedError) {
    settleHostJob(runtime, job.jobId, { state: 'lost', error: error.message })
    return 'settled'
  }
  if (job.environmentId !== COORDINATOR_HOST_ID && failedBeforeSending(error)) {
    releaseHostJobSend(db, job.jobId)
    noteHostJobError(db, job.jobId, errorText(error))
    return 'failed'
  }
  const answered = job.environmentId === COORDINATOR_HOST_ID || !serverNeverAnswered(error)
  settleHostJob(runtime, job.jobId, {
    state: answered ? 'failed' : 'uncertain',
    error: errorText(error)
  })
  return 'settled'
}

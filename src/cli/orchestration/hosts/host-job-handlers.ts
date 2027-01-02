import { randomUUID } from 'node:crypto'
import type { CommandHandler } from '../../dispatch/dispatch'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { printResult } from '../../output/command-result-output'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../../arguments/flags'
import type { HostJob, HostJobShow } from '#shared/orchestration/hosts/host-job-contract'
import { RuntimeClientError } from '../../runtime/connection/types'

// Each show waits this long on the host; --wait repeats it until the job ends (or --timeout).
const WAIT_STEP_MS = 60_000
// A show answers after its wait, so its call outlives the wait by this much.
const SHOW_GRACE_MS = 30_000
// With --wait a job on a full host queues this long for room unless --queue-ms says otherwise.
const WAIT_QUEUE_MS = 600_000
// The start answers once the job is placed, so the call outlives its queue by this much.
const START_GRACE_MS = 60_000

// A start's call covers its queue too: one placed on a pod made for it (probed, its terminal made)
// can outlast it, so it is sent again under the same request, which finds the job it started.
const START_RESENDS = 3
// A show that outlasted its call (a slow host) only reads the job, so it is asked again.
const SHOW_RETRIES = 3

/** Calls again while the call timed out on this side; the request is keyed, so it runs once. */
async function againOnTimeout<T>(tries: number, call: () => Promise<T>): Promise<T> {
  for (let left = tries; ; left -= 1) {
    try {
      return await call()
    } catch (error) {
      if (!(error instanceof RuntimeClientError && error.code === 'runtime_timeout') || left <= 0) {
        throw error
      }
    }
  }
}

function jobLine(job: HostJob): string {
  const exit = job.exitCode === null ? '' : ` exit=${job.exitCode}`
  const error = job.error ? ` (${job.error})` : ''
  const state = job.seeding
    ? `starting (cloning ${job.seeding.hostRepo} into ${job.seeding.path} since ${job.seeding.since})`
    : job.state
  return `${job.jobId} ${state}${exit} on ${job.hostName}: ${job.command}${error}`
}

function formatShow(show: HostJobShow): string {
  const terminal = show.job.terminal ? `\nterminal: ${show.job.terminal}` : ''
  const output = show.output?.length ? `\n${show.output.join('\n')}` : ''
  return `${jobLine(show.job)}${terminal}${output}`
}

function settled(show: HostJobShow): boolean {
  return show.job.state !== 'starting' && show.job.state !== 'running'
}

/** A finished job's own status becomes the command's, so scripts can branch on it; a started one may still be going. */
function exitWith(show: HostJobShow, started = false): void {
  if (show.job.state === 'exited' && show.job.exitCode !== null && show.job.exitCode !== 0) {
    process.exitCode = show.job.exitCode
  } else if (show.job.state !== 'exited' && !(started && !settled(show))) {
    process.exitCode = 1
  }
}

/** --with names the worker whose host and worktree the job runs in; else --on and --worktree. */
function jobWhere(flags: Map<string, string | boolean>) {
  const attachTo = getOptionalStringFlag(flags, 'with')
  return attachTo
    ? { with: attachTo }
    : { on: getRequiredStringFlag(flags, 'on'), worktree: getRequiredStringFlag(flags, 'worktree') }
}

export const ORCHESTRATION_JOB_HANDLERS: Record<string, CommandHandler> = {
  'orchestration job-start': async ({ flags, client, json }) => {
    const queueMs =
      getOptionalNonNegativeIntegerFlag(flags, 'queue-ms') ??
      (flags.has('wait') ? WAIT_QUEUE_MS : undefined)
    const start = {
      ...jobWhere(flags),
      command: getRequiredStringFlag(flags, 'command'),
      weight: getOptionalStringFlag(flags, 'weight'),
      repo: getOptionalStringFlag(flags, 'repo'),
      queueMs,
      request: getOptionalStringFlag(flags, 'retry-request') ?? randomUUID(),
      from: getOptionalStringFlag(flags, 'from')
    }
    let response = await againOnTimeout(START_RESENDS, () =>
      client.call<RpcResultByMethod['orchestration.jobStart']>(
        'orchestration.jobStart',
        start,
        queueMs ? { timeoutMs: queueMs + START_GRACE_MS } : undefined
      )
    )
    const timeoutMs = getOptionalPositiveIntegerFlag(flags, 'timeout')
    const deadline = timeoutMs === undefined ? null : Date.now() + timeoutMs
    while (flags.has('wait') && !settled(response.result)) {
      const left = deadline === null ? WAIT_STEP_MS : deadline - Date.now()
      if (left <= 0) {
        break
      }
      const waitMs = Math.min(WAIT_STEP_MS, left)
      const job = response.result.job.jobId
      response = await againOnTimeout(SHOW_RETRIES, () =>
        client.call('orchestration.jobShow', { job, waitMs }, { timeoutMs: waitMs + SHOW_GRACE_MS })
      )
    }
    printResult(response, json, formatShow)
    if (flags.has('wait') && !settled(response.result)) {
      // Like timeout(1): the job still runs; read it later with job-show.
      process.exitCode = 124
      return
    }
    exitWith(response.result, true)
  },
  'orchestration job-show': async ({ flags, client, json }) => {
    const waitMs = getOptionalNonNegativeIntegerFlag(flags, 'wait-ms')
    const response = await client.call(
      'orchestration.jobShow',
      {
        job: getRequiredStringFlag(flags, 'job'),
        waitMs,
        lines: getOptionalNonNegativeIntegerFlag(flags, 'lines')
      },
      waitMs ? { timeoutMs: waitMs + SHOW_GRACE_MS } : undefined
    )
    printResult(response, json, formatShow)
    exitWith(response.result)
  },
  'orchestration job-list': async ({ flags, client, json }) => {
    const result = await client.call('orchestration.jobList', {
      limit: getOptionalNonNegativeIntegerFlag(flags, 'limit')
    })
    printResult(result, json, (r) => (r.jobs.length ? r.jobs.map(jobLine).join('\n') : 'No jobs.'))
  }
}

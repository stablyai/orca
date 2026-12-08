import { randomUUID } from 'node:crypto'
import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../../arguments/flags'
import type { HostJob, HostJobShow } from '../../../shared/orchestration/hosts/host-job-contract'

// Each show waits this long on the host; --wait repeats it until the job ends.
const WAIT_STEP_MS = 60_000
// With --wait a job on a full host queues this long for room unless --queue-ms says otherwise.
const WAIT_QUEUE_MS = 600_000
// The start answers once the job is placed, so the call outlives its queue by this much.
const START_GRACE_MS = 60_000

function jobLine(job: HostJob): string {
  const exit = job.exitCode === null ? '' : ` exit=${job.exitCode}`
  const error = job.error ? ` (${job.error})` : ''
  return `${job.jobId} ${job.state}${exit} on ${job.hostName}: ${job.command}${error}`
}

function formatShow(show: HostJobShow): string {
  const terminal = show.job.terminal ? `\nterminal: ${show.job.terminal}` : ''
  const output = show.output?.length ? `\n${show.output.join('\n')}` : ''
  return `${jobLine(show.job)}${terminal}${output}`
}

function settled(show: HostJobShow): boolean {
  return show.job.state !== 'starting' && show.job.state !== 'running'
}

/** A finished job's own status becomes the command's, so scripts can branch on it. */
function exitWith(show: HostJobShow): void {
  if (show.job.state === 'exited' && show.job.exitCode !== null && show.job.exitCode !== 0) {
    process.exitCode = show.job.exitCode
  } else if (show.job.state !== 'exited') {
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
    let response = await client.call<HostJobShow>(
      'orchestration.jobStart',
      {
        ...jobWhere(flags),
        command: getRequiredStringFlag(flags, 'command'),
        weight: getOptionalStringFlag(flags, 'weight'),
        repo: getOptionalStringFlag(flags, 'repo'),
        queueMs,
        request: getOptionalStringFlag(flags, 'retry-request') ?? randomUUID(),
        from: getOptionalStringFlag(flags, 'from')
      },
      queueMs ? { timeoutMs: queueMs + START_GRACE_MS } : undefined
    )
    while (flags.has('wait') && !settled(response.result)) {
      response = await client.call<HostJobShow>('orchestration.jobShow', {
        job: response.result.job.jobId,
        waitMs: WAIT_STEP_MS
      })
    }
    printResult(response, json, formatShow)
    exitWith(response.result)
  },
  'orchestration job-show': async ({ flags, client, json }) => {
    const response = await client.call<HostJobShow>('orchestration.jobShow', {
      job: getRequiredStringFlag(flags, 'job'),
      waitMs: getOptionalNonNegativeIntegerFlag(flags, 'wait-ms'),
      lines: getOptionalNonNegativeIntegerFlag(flags, 'lines')
    })
    printResult(response, json, formatShow)
    exitWith(response.result)
  },
  'orchestration job-list': async ({ flags, client, json }) => {
    const result = await client.call<{ jobs: HostJob[] }>('orchestration.jobList', {
      limit: getOptionalNonNegativeIntegerFlag(flags, 'limit')
    })
    printResult(result, json, (r) => (r.jobs.length ? r.jobs.map(jobLine).join('\n') : 'No jobs.'))
  }
}

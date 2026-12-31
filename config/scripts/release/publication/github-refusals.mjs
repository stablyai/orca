import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const MINUTE_MS = 60_000
const FIRST_PAUSE_MS = 15_000
const LONGEST_PAUSE_MS = 5 * MINUTE_MS
const POLL_MS = 15_000
const FAILED_CONCLUSIONS = [
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'startup_failure'
]
const NETWORK_CODE =
  /^(ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|EHOSTUNREACH|ENETUNREACH|UND_ERR_)/
const GH_REFUSAL =
  /HTTP (408|429|5\d\d)\b|rate limit|connection (reset|refused)|timeout|timed out|no such host|unexpected EOF|error connecting to/i

/** GitHub gave no answer (rate limit, 5xx, network). A real answer, such as a missing permission, is none. */
export function isRefusal(error) {
  const status = error?.status ?? error?.response?.status
  if (typeof status === 'number') {
    const headers = error?.response?.headers ?? {}
    return (
      status >= 500 ||
      status === 408 ||
      status === 429 ||
      (status === 403 &&
        (Boolean(headers['retry-after']) ||
          String(headers['x-ratelimit-remaining']) === '0' ||
          /rate limit/i.test(String(error?.message))))
    )
  }
  const code = error?.code ?? error?.cause?.code
  return (typeof code === 'string' && NETWORK_CODE.test(code)) || error?.message === 'fetch failed'
}

export function pauseAfter(error, refusalsInARow, now) {
  const headers = error?.response?.headers ?? {}
  const growing = Math.min(FIRST_PAUSE_MS * 2 ** (refusalsInARow - 1), LONGEST_PAUSE_MS)
  const retryAfterMs = Number(headers['retry-after']) * 1000
  if (retryAfterMs > 0) {
    return Math.max(growing, retryAfterMs)
  }
  if (String(headers['x-ratelimit-remaining']) === '0') {
    const resetMs = Number(headers['x-ratelimit-reset']) * 1000 - now + 2000
    return resetMs > growing ? resetMs : growing
  }
  return growing
}

export class GitHubRefusedError extends Error {}

/**
 * Repeats `check` until it returns true. Its own errors end the wait at once. Pauses after refusals
 * don't use up `answersMs`, but `totalMs` ends everything.
 */
export async function waitThroughRefusals(
  check,
  { answersMs, totalMs, timedOut, warn, pollMs = POLL_MS, now = Date.now, sleep = delay }
) {
  const start = now()
  let deadline = start + answersMs
  let refusalsInARow = 0
  while (now() < Math.min(deadline, start + totalMs)) {
    let pause = pollMs
    try {
      if (await check()) {
        return
      }
      refusalsInARow = 0
    } catch (error) {
      if (!isRefusal(error)) {
        throw error
      }
      pause = pauseAfter(error, ++refusalsInARow, now())
      if (now() + pause >= start + totalMs) {
        throw new GitHubRefusedError(`GitHub kept refusing: ${error.message}`, { cause: error })
      }
      deadline += pause
      warn(`GitHub refused (${error.message}); asking again in ${Math.ceil(pause / 1000)} s`)
    }
    await sleep(pause)
  }
  throw new Error(timedOut)
}

const listJobs = ({ github, context }) =>
  github.paginate(github.rest.actions.listJobsForWorkflowRun, {
    ...context.repo,
    run_id: context.runId,
    filter: 'latest',
    per_page: 100
  })

/** Sets the output `refused` when only GitHub's refusals stopped the wait, so the draft is kept for a rerun. */
async function waitAndReportRefusal(check, { core }, options, clock) {
  try {
    await waitThroughRefusals(check, { warn: core.warning, ...options, ...clock })
  } catch (error) {
    if (error instanceof GitHubRefusedError) {
      core.setOutput('refused', 'true')
    }
    throw error
  }
}

// A runner that has built an app waits out a refusal only if the limit resets soon.
const BUILDER_WAIT = { answersMs: 30 * MINUTE_MS, totalMs: 45 * MINUTE_MS, pollMs: 30_000 }

const templateCheck =
  ({ github, context }, { allLanes }) =>
  async () => {
    const jobs = await listJobs({ github, context })
    const lanes = jobs.filter((job) => job.name.startsWith('orcad-template / '))
    const failed = lanes.find(
      (job) => job.status === 'completed' && FAILED_CONCLUSIONS.includes(job.conclusion)
    )
    if (failed) {
      throw new Error(`Template qualification failed: ${failed.name}`)
    }
    if (allLanes && (lanes.length === 0 || lanes.some((job) => job.status !== 'completed'))) {
      return false
    }
    const artifacts = await github.paginate(github.rest.actions.listWorkflowRunArtifacts, {
      ...context.repo,
      run_id: context.runId,
      per_page: 100
    })
    return artifacts.some((artifact) => artifact.name === 'orcad-template' && !artifact.expired)
  }

export async function confirmTemplateQualification(tools, clock) {
  await waitAndReportRefusal(
    templateCheck(tools, { allLanes: true }),
    tools,
    {
      answersMs: 30 * MINUTE_MS,
      // GitHub's limit resets within the hour.
      totalMs: 70 * MINUTE_MS,
      timedOut: 'Timed out waiting for the qualified orcad template'
    },
    clock
  )
}

/** For the jobs that package the template. */
export async function waitForTemplate(tools, clock) {
  await waitAndReportRefusal(
    templateCheck(tools, { allLanes: false }),
    tools,
    { ...BUILDER_WAIT, timedOut: 'Timed out waiting for the qualified orcad template' },
    clock
  )
}

/** The adhoc draft exists only once its template is qualified, so nothing unqualified gets signed. */
export async function waitForAdhocDraft(tools, clock) {
  const check = async () => {
    const draft = (await listJobs(tools)).find((job) => job.name === 'prepare-adhoc-mac-release')
    if (draft?.status !== 'completed') {
      return false
    }
    if (draft.conclusion !== 'success') {
      throw new Error(`Adhoc draft did not succeed: ${draft.conclusion}`)
    }
    return true
  }
  await waitAndReportRefusal(
    check,
    tools,
    { ...BUILDER_WAIT, timedOut: 'Timed out waiting for the qualified adhoc draft' },
    clock
  )
}

export async function waitForMacPublication({ github, context, core }, { macJob, channel }, clock) {
  const hourly = channel === 'hourly'
  const check = async () => {
    const mac = (await listJobs({ github, context })).find((job) => job.name === macJob)
    if (mac?.status !== 'completed') {
      return false
    }
    // The hourly job can fail pruning old releases after making this tag live.
    const published = hourly
      ? ['success', 'failure'].includes(mac.conclusion) &&
        mac.steps?.some(
          (step) => step.name === 'Publish the verified release' && step.conclusion === 'success'
        )
      : mac.conclusion === 'success'
    if (!published) {
      throw new Error('macOS publication did not succeed')
    }
    return true
  }
  await waitThroughRefusals(check, {
    answersMs: (hourly ? 25 : 150) * MINUTE_MS,
    // The hourly run has a second publisher, and the next hourly waits for this run.
    totalMs: (hourly ? 60 : 155) * MINUTE_MS,
    timedOut: 'Timed out waiting for macOS publication',
    warn: core.warning,
    ...clock
  })
}

/** Runs one repeatable `gh` command. gh hides GitHub's headers, so its pauses only grow. */
export async function runGh(
  args,
  {
    run = spawnSync,
    // Uploading a whole app takes longer than the other commands.
    totalMs = Number(process.env.GH_TOTAL_MINUTES || 10) * MINUTE_MS,
    now = Date.now,
    sleep = delay
  } = {}
) {
  const start = now()
  for (let refusals = 1; ; refusals += 1) {
    const result = run('gh', args, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: Math.max(1, start + totalMs - now())
    })
    process.stderr.write(result.stderr ?? '')
    if (result.status === 0) {
      return { status: 0, stdout: result.stdout, refused: false }
    }
    const refused = result.error?.code === 'ETIMEDOUT' || GH_REFUSAL.test(result.stderr ?? '')
    const pause = pauseAfter(null, refusals, now())
    if (!refused || now() + pause >= start + totalMs) {
      return { status: result.status || 1, stdout: '', refused }
    }
    console.error(`::warning::GitHub refused; asking again in ${pause / 1000} s`)
    await sleep(pause)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { status, stdout, refused } = await runGh(process.argv.slice(2))
  process.stdout.write(stdout)
  if (refused && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, 'refused=true\n')
  }
  process.exitCode = status
}

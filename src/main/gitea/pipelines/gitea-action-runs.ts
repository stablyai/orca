import type {
  GiteaActionJob,
  GiteaActionRun,
  GiteaActionRunsResult,
  GiteaActionStatus,
  GiteaJobLogResult
} from '../../../shared/gitea/gitea-action-types'
import type { GiteaMutationResult } from '../../../shared/gitea/gitea-types'
import { stripAnsiEscapeSequences } from '../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { resolveGiteaRepoTarget, type GiteaRepoTarget } from '../requests/gitea-repo-target'
import {
  encodedRepoPath,
  giteaRepoGet,
  giteaRepoGetText,
  giteaRepoWrite
} from '../requests/gitea-request'

// Gitea answers `{status, conclusion}` like GitHub; Forgejo folds both into `status`.
type RawRun = {
  id?: number
  display_title?: string
  title?: string
  path?: string
  workflow_id?: string
  status?: string
  conclusion?: string | null
  head_sha?: string
  commit_sha?: string
  html_url?: string
}
type RawJob = {
  id?: number
  run_id?: number
  name?: string
  status?: string
  conclusion?: string | null
  html_url?: string
}

const MAX_RUNS = 10
const LOG_TIMEOUT_MS = 30_000
// The tail is what explains a failure; very long logs stay readable in the browser.
const MAX_LOG_CHARS = 512 * 1024
const NOT_A_GITEA_REPO = 'This repository is not a recognized Gitea remote.'

export function giteaActionStatus(status?: string, conclusion?: string | null): GiteaActionStatus {
  switch ((conclusion || status || '').toLowerCase()) {
    case 'success':
      return 'success'
    case 'failure':
      return 'failure'
    case 'cancelled':
      return 'cancelled'
    case 'skipped':
      return 'skipped'
    case 'running':
    case 'in_progress':
      return 'running'
    default:
      return 'pending'
  }
}

function mapJob(raw: RawJob, runId: number): GiteaActionJob | null {
  if (typeof raw.id !== 'number') {
    return null
  }
  return {
    id: raw.id,
    runId: raw.run_id ?? runId,
    name: raw.name?.trim() || `#${raw.id}`,
    status: giteaActionStatus(raw.status, raw.conclusion),
    ...(raw.html_url ? { htmlUrl: raw.html_url } : {})
  }
}

function runsPath(repo: Parameters<typeof encodedRepoPath>[0]): string {
  return `/repos/${encodedRepoPath(repo)}/actions/runs`
}

/** The newest Actions runs for a commit, with their jobs. */
export async function listGiteaActionRuns(
  target: GiteaRepoTarget,
  headSha: string
): Promise<GiteaActionRunsResult> {
  const repo = await resolveGiteaRepoTarget(target)
  if (!repo || !headSha) {
    return { available: false, runs: [] }
  }
  const list = await giteaRepoGet<{ workflow_runs?: RawRun[] }>(
    repo,
    runsPath(repo),
    { searchParams: { head_sha: headSha, limit: MAX_RUNS }, allowNotFound: true },
    true
  )
  if (!list) {
    return { available: false, runs: [] }
  }
  // Servers that ignore the head_sha filter would list other commits' runs.
  const raws = (list.workflow_runs ?? [])
    .filter((run): run is RawRun & { id: number } => typeof run.id === 'number')
    .filter((run) => (run.head_sha ?? run.commit_sha ?? headSha) === headSha)
    .sort((a, b) => b.id - a.id)
    .slice(0, MAX_RUNS)
  const runs = await Promise.all(
    raws.map(async (raw): Promise<GiteaActionRun> => {
      const jobs = await giteaRepoGet<{ jobs?: RawJob[] } | RawJob[]>(
        repo,
        `${runsPath(repo)}/${raw.id}/jobs`,
        {},
        true
      )
      const rawJobs = Array.isArray(jobs) ? jobs : (jobs?.jobs ?? [])
      const workflow = (raw.path ?? raw.workflow_id)?.split('@')[0]
      return {
        id: raw.id,
        title: raw.display_title?.trim() || raw.title?.trim() || workflow || `#${raw.id}`,
        ...(workflow ? { workflow } : {}),
        status: giteaActionStatus(raw.status, raw.conclusion),
        ...(raw.html_url ? { htmlUrl: raw.html_url } : {}),
        jobs: rawJobs.flatMap((job) => mapJob(job, raw.id) ?? [])
      }
    })
  )
  return { available: true, runs }
}

export async function getGiteaActionJobLog(
  target: GiteaRepoTarget,
  jobId: number
): Promise<GiteaJobLogResult> {
  const repo = await resolveGiteaRepoTarget(target)
  if (!repo) {
    return { ok: false, error: NOT_A_GITEA_REPO }
  }
  const text = await giteaRepoGetText(
    repo,
    `/repos/${encodedRepoPath(repo)}/actions/jobs/${jobId}/logs`,
    {
      timeoutMs: LOG_TIMEOUT_MS
    }
  )
  if (text === null) {
    return { ok: false, error: 'Could not load the job log.' }
  }
  const log = stripAnsiEscapeSequences(text)
  return log.length > MAX_LOG_CHARS
    ? { ok: true, log: log.slice(-MAX_LOG_CHARS), truncated: true }
    : { ok: true, log, truncated: false }
}

/** Re-runs one job, or the whole run when `jobId` is omitted. */
export async function rerunGiteaAction(
  target: GiteaRepoTarget,
  runId: number,
  jobId?: number
): Promise<GiteaMutationResult> {
  const repo = await resolveGiteaRepoTarget(target)
  if (!repo) {
    return { ok: false, error: NOT_A_GITEA_REPO }
  }
  const base = `/repos/${encodedRepoPath(repo)}/actions`
  const paths =
    jobId === undefined
      ? [`${base}/runs/${runId}/rerun`]
      : // Gitea nests the job under its run; Forgejo addresses the job directly.
        [`${base}/runs/${runId}/jobs/${jobId}/rerun`, `${base}/jobs/${jobId}/rerun`]
  let result = await giteaRepoWrite<unknown>(repo, paths[0], { method: 'POST' })
  if (!result.ok && paths[1] && (result.status === 404 || result.status === 405)) {
    result = await giteaRepoWrite<unknown>(repo, paths[1], { method: 'POST' })
  }
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}

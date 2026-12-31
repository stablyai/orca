import type { GitLabPipelineJob } from '#shared/gitlab/gitlab-types'
import { encodedProject } from '../projects/project-path-encoding'
import { gitLabRunTimes } from './gitlab-run-times'
import {
  fetchAllGitLabPages,
  GitLabIncompletePaginationError
} from '../requests/gitlab-paginated-list'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import { stripGitLabSubfolder, type ProjectRef } from '../projects/project-ref-parser'
import { resolveGitLabRemoteProjectPath } from '../projects/glab-remote-web-origin'
import { isSameGitLabProjectRef } from '#shared/gitlab/gitlab-project-ref'

// Child CI jobs live under bridge pipelines, not the parent pipeline's jobs endpoint.

// Bound child-pipeline expansion per details load.
const MAX_CHILD_PIPELINES_TO_EXPAND = 20
// Each fetch launches glab; cap polling fan-out to match the shared CLI admission limit.
const MAX_CONCURRENT_CHILD_FETCHES = 4

type GitLabRawJob = {
  id?: number
  name?: string
  stage?: string
  status?: string
  allow_failure?: boolean
  web_url?: string
  duration?: number | null
  started_at?: string | null
  finished_at?: string | null
}

type GitLabRawBridge = {
  id?: number
  name?: string
  stage?: string
  status?: string
  allow_failure?: boolean
  web_url?: string
  duration?: number | null
  started_at?: string | null
  finished_at?: string | null
  downstream_pipeline?: {
    id?: number
    project_id?: number
    status?: string
    web_url?: string
  } | null
}

function mapPipelineJob(
  raw: GitLabRawJob,
  pipelineId: number,
  projectRef: ProjectRef | undefined
): GitLabPipelineJob {
  return {
    id: raw.id ?? 0,
    pipelineId,
    ...(projectRef ? { projectRef } : {}),
    name: raw.name ?? '',
    stage: raw.stage ?? '',
    status: raw.status ?? '',
    ...(typeof raw.allow_failure === 'boolean' ? { allowFailure: raw.allow_failure } : {}),
    webUrl: raw.web_url ?? '',
    duration: typeof raw.duration === 'number' ? raw.duration : null,
    ...gitLabRunTimes(raw)
  }
}

function mapBridgeAsJob(raw: GitLabRawBridge, pipelineId: number): GitLabPipelineJob {
  const childStatus = raw.downstream_pipeline?.status
  return {
    // Bridges have no real job ID; prevent Checks from calling trace/retry APIs on them.
    id: 0,
    pipelineId,
    name: raw.name ?? 'bridge',
    stage: raw.stage ?? '',
    // Bridge status may remain successful while its downstream pipeline is running or failed.
    status: childStatus || raw.status || '',
    ...(typeof raw.allow_failure === 'boolean' ? { allowFailure: raw.allow_failure } : {}),
    webUrl: raw.downstream_pipeline?.web_url ?? raw.web_url ?? '',
    duration: typeof raw.duration === 'number' ? raw.duration : null,
    // The trigger job's own times can end long before the child pipeline it now stands for.
    ...(childStatus ? {} : gitLabRunTimes(raw))
  }
}

/** GitLab returns jobs newest first; ascending ids follow the pipeline's stages. */
function inCreationOrder<T extends { id?: number }>(jobs: T[]): T[] {
  return jobs.sort((a, b) => (a.id ?? 0) - (b.id ?? 0))
}

async function fetchPipelineJobList(
  repoPath: string,
  projectRef: ProjectRef,
  pipelineId: number,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions,
  signal: AbortSignal,
  mrProjectRef: ProjectRef
): Promise<GitLabPipelineJob[]> {
  // glab pins an authorized host to the original MR ref by object identity.
  const jobs = await fetchAllGitLabPages<GitLabRawJob>(
    repoPath,
    projectRef.host === mrProjectRef.host ? mrProjectRef : projectRef,
    `projects/${encodedProject(projectRef.path)}/pipelines/${pipelineId}/jobs`,
    connectionId,
    localGitOptions,
    signal
  )
  const jobProjectRef = isSameGitLabProjectRef(projectRef, mrProjectRef) ? undefined : projectRef
  return inCreationOrder(jobs).map((job) => mapPipelineJob(job, pipelineId, jobProjectRef))
}

async function fetchPipelineBridges(
  repoPath: string,
  mrProjectRef: ProjectRef,
  projectPath: string,
  pipelineId: number,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions,
  signal: AbortSignal
): Promise<GitLabRawBridge[]> {
  const bridges = await fetchAllGitLabPages<GitLabRawBridge>(
    repoPath,
    mrProjectRef,
    `projects/${encodedProject(projectPath)}/pipelines/${pipelineId}/bridges`,
    connectionId,
    localGitOptions,
    signal
  )
  return inCreationOrder(bridges)
}

function childPipelineTarget(
  bridge: GitLabRawBridge,
  repoPath: string,
  parentProjectRef: ProjectRef,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions
): { projectRef: ProjectRef; pipelineId: number } | null {
  const childId = bridge.downstream_pipeline?.id
  if (typeof childId !== 'number') {
    return null
  }
  // Derive cross-project child paths from web URLs; missing URLs fall back to same-project lookup.
  const webUrl = bridge.downstream_pipeline?.web_url
  if (webUrl) {
    try {
      const url = new URL(webUrl)
      const marker = url.pathname.indexOf('/-/pipelines/')
      if (marker > 0) {
        const candidate = resolveGitLabRemoteProjectPath(
          {
            host: parentProjectRef.host,
            path: url.pathname.slice(1, marker).replace(/\/$/, '')
          },
          webUrl,
          repoPath,
          connectionId,
          localGitOptions
        )
        const projectRef =
          !candidate.subfolder && parentProjectRef.subfolder
            ? stripGitLabSubfolder(candidate, parentProjectRef.subfolder)
            : candidate
        if (projectRef.path) {
          return { projectRef, pipelineId: childId }
        }
      }
    } catch {
      // Fall back to the parent project.
    }
  }
  return { projectRef: parentProjectRef, pipelineId: childId }
}

/** Results stay in input order; a shared cursor keeps fast workers from idling behind a slow batch. */
async function mapWithConcurrencyLimit<T, R>(
  items: T[],
  limit: number,
  run: (item: T) => Promise<R>
): Promise<R[]> {
  const out = Array.from({ length: items.length }) as R[]
  let cursor = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor
        cursor += 1
        out[index] = await run(items[index])
      }
    })
  )
  return out
}

export async function fetchPipelineJobs(
  repoPath: string,
  projectRef: ProjectRef,
  pipelineId: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  mrProjectRef: ProjectRef = projectRef
): Promise<GitLabPipelineJob[]> {
  // Once the graph has failed, stop sibling page walks nobody will read.
  const graphFailed = new AbortController()
  const failGraph = (error: unknown): never => {
    graphFailed.abort()
    throw error
  }
  // Bridges and children tolerate a failed first page (e.g. a forbidden child project), never a partial list.
  const tolerateUnreadable =
    <T>(fallback: T) =>
    (error: unknown): T =>
      error instanceof GitLabIncompletePaginationError ? failGraph(error) : fallback

  const [parentJobs, bridges] = await Promise.all([
    fetchPipelineJobList(
      repoPath,
      projectRef,
      pipelineId,
      connectionId,
      localGitOptions,
      graphFailed.signal,
      mrProjectRef
    ).catch(failGraph),
    fetchPipelineBridges(
      repoPath,
      mrProjectRef,
      projectRef.path,
      pipelineId,
      connectionId,
      localGitOptions,
      graphFailed.signal
    ).catch(tolerateUnreadable([] as GitLabRawBridge[]))
  ])

  const childTargets: { projectRef: ProjectRef; pipelineId: number }[] = []
  const seenChildIds = new Set<number>()
  // Past the cap, the newest children are the ones to expand.
  for (const bridge of bridges.toReversed()) {
    const target = childPipelineTarget(bridge, repoPath, projectRef, connectionId, localGitOptions)
    if (!target || seenChildIds.has(target.pipelineId)) {
      continue
    }
    seenChildIds.add(target.pipelineId)
    childTargets.push(target)
    if (childTargets.length >= MAX_CHILD_PIPELINES_TO_EXPAND) {
      break
    }
  }
  childTargets.reverse()

  const childJobBatches = await mapWithConcurrencyLimit(
    childTargets,
    MAX_CONCURRENT_CHILD_FETCHES,
    (target) =>
      fetchPipelineJobList(
        repoPath,
        target.projectRef,
        target.pipelineId,
        connectionId,
        localGitOptions,
        graphFailed.signal,
        mrProjectRef
      ).catch(tolerateUnreadable([] as GitLabPipelineJob[]))
  )

  // Keep parent/child job order; a bridge rollup collapses only into its own child's same-named job.
  const expandedNamesByPipeline = new Map(
    childTargets.map((target, index) => [
      target.pipelineId,
      new Set(childJobBatches[index].map((job) => job.name))
    ])
  )
  const seenJobIds = new Set<number>()
  const out: GitLabPipelineJob[] = []
  for (const job of [...parentJobs, ...childJobBatches.flat()]) {
    if (job.id) {
      if (seenJobIds.has(job.id)) {
        continue
      }
      seenJobIds.add(job.id)
    }
    out.push(job)
  }
  for (const bridge of bridges) {
    const childId = bridge.downstream_pipeline?.id
    if (
      bridge.name &&
      childId !== undefined &&
      expandedNamesByPipeline.get(childId)?.has(bridge.name)
    ) {
      continue
    }
    out.push(mapBridgeAsJob(bridge, pipelineId))
  }
  return out
}

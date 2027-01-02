import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../api/rate-limit'
import { resolveGitHubRepoExecution } from '../repositories/github-api-repository'
import { githubHostExecOptions } from '../repositories/github-repository-host'
import type { LocalGitExecOptions } from '../repositories/github-repository-identity'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type {
  HostedMergeQueueEntry,
  HostedMergeQueueReadResult,
  HostedMergeQueueSnapshot
} from '#shared/source-control/merge-queue/hosted-merge-queue-types'
import type { GhExecOptions } from '../client/github-exec-scope'
import {
  GITHUB_DEFAULT_BRANCH_QUERY,
  GITHUB_MERGE_QUEUE_QUERY,
  parseDepartureClassifications,
  parseGitHubMergeQueueResponse
} from './github-merge-queue-query'
import {
  applyDepartures,
  findDepartedMine,
  staleOrError,
  type DepartureClassification
} from './merge-queue-departures'
import { commitMergeQueueRead, getMergeQueueMemory } from './merge-queue-memory'

export type MergeQueueReadArgs = {
  repoId: string
  repoPath: string
  connectionId: string | null
  localGitOptions?: LocalGitExecOptions
}

const inFlight = new Map<string, Promise<HostedMergeQueueReadResult>>()

/** Coalesced per repo: polls from several headers of one repo share a read. */
export function readGitHubMergeQueue(
  args: MergeQueueReadArgs
): Promise<HostedMergeQueueReadResult> {
  const running = inFlight.get(args.repoId)
  if (running) {
    return running
  }
  const read = readOnce(args).finally(() => inFlight.delete(args.repoId))
  inFlight.set(args.repoId, read)
  return read
}

async function graphql(
  ownerRepo: GitHubRepositoryIdentity,
  ghOptions: GhExecOptions,
  query: string,
  variables: Record<string, string>
): Promise<string> {
  noteRepositoryRateLimitSpend(ownerRepo, 'graphql', 1, ghOptions)
  const args = ['api', 'graphql', '-f', `query=${query}`]
  for (const [key, value] of Object.entries(variables)) {
    args.push('-f', `${key}=${value}`)
  }
  return (await ghExecFileAsync(args, ghOptions)).stdout
}

async function readOnce(args: MergeQueueReadArgs): Promise<HostedMergeQueueReadResult> {
  const memory = getMergeQueueMemory(args.repoId)
  // Read at fallback time: a dismissal may have changed it since this read began.
  const latest = (): HostedMergeQueueSnapshot | null =>
    getMergeQueueMemory(args.repoId)?.last ?? null
  try {
    const execution = await resolveGitHubRepoExecution(
      args.repoPath,
      undefined,
      args.connectionId,
      args.localGitOptions
    )
    const ownerRepo = execution.ownerRepo
    if (!ownerRepo) {
      return { status: 'unsupported' }
    }
    const ghOptions: GhExecOptions = { ...execution.ghOptions, ...githubHostExecOptions(ownerRepo) }
    if (repositoryRateLimitGuard(ownerRepo, 'graphql', ghOptions).blocked) {
      return staleOrError(latest())
    }
    const repoVars = { owner: ownerRepo.owner, repo: ownerRepo.repo }
    let branch = memory?.branch ?? null
    if (!branch) {
      const stdout = await graphql(ownerRepo, ghOptions, GITHUB_DEFAULT_BRANCH_QUERY, repoVars)
      branch = parseGitHubMergeQueueResponse(stdout, '').defaultBranch
      if (!branch) {
        return { status: 'unsupported' }
      }
    }
    const stdout = await graphql(ownerRepo, ghOptions, GITHUB_MERGE_QUEUE_QUERY, {
      ...repoVars,
      branch
    })
    const parsed = parseGitHubMergeQueueResponse(stdout, branch)
    if (!parsed.queue) {
      commitMergeQueueRead(args.repoId, memory, {
        branch,
        entries: [],
        pending: [],
        departures: [],
        last: null
      })
      return { status: 'no-queue' }
    }
    const next = parsed.queue.entries
    const departed = memory ? findDepartedMine(memory.entries, next, memory.pending) : []
    const classified = departed.length
      ? await classifyDepartures(ownerRepo, ghOptions, departed)
      : []
    const now = Date.now()
    const { departures, pending } = applyDepartures({
      departures: memory?.departures ?? [],
      departed,
      classified,
      next,
      now
    })
    const snapshot = { ...parsed.queue, departures, readAt: now, stale: false }
    const committed = commitMergeQueueRead(args.repoId, memory, {
      branch,
      entries: next,
      pending,
      departures,
      last: snapshot
    })
    return { status: 'ok', snapshot: committed.last ?? snapshot }
  } catch (error) {
    console.warn('readGitHubMergeQueue', error instanceof Error ? error.message : error)
    return staleOrError(latest())
  }
}

async function classifyDepartures(
  ownerRepo: GitHubRepositoryIdentity,
  ghOptions: GhExecOptions,
  departed: HostedMergeQueueEntry[]
): Promise<DepartureClassification[]> {
  const unknown = departed.map((entry) => ({ prNumber: entry.prNumber, kind: 'unknown' as const }))
  if (repositoryRateLimitGuard(ownerRepo, 'graphql', ghOptions).blocked) {
    return unknown
  }
  const fields = departed
    .map(
      (entry) =>
        `pr${entry.prNumber}: pullRequest(number: ${entry.prNumber}) { merged timelineItems(last: 1, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) { nodes { ... on RemovedFromMergeQueueEvent { reason createdAt } } } }`
    )
    .join(' ')
  try {
    const stdout = await graphql(
      ownerRepo,
      ghOptions,
      `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${fields} } }`,
      { owner: ownerRepo.owner, repo: ownerRepo.repo }
    )
    return parseDepartureClassifications(stdout, departed)
  } catch {
    return unknown
  }
}

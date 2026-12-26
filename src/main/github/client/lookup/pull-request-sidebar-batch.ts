import { AsyncLocalStorage } from 'node:async_hooks'
import type { GitHubRepositoryIdentity } from '../../../../shared/github/repositories/repository-identity'
import {
  githubRepoIdentityKey,
  isDefaultGitHubHost
} from '../../../../shared/github/repositories/repository-identity-key'
import { codeHostReadExecutionScope } from '../../../source-control/code-host-read-execution-scope'
import { classifyPRRefreshError } from '../../pull-requests/refresh/pr-refresh-error-classification'
import { withOperationSlot } from '../../execution/github-operation-slots'
import type { GhExecOptions } from '../github-exec-scope'
import {
  parsePullRequestSidebarResponse,
  readPullRequestSidebarFirstPages,
  readPullRequestSidebarQuery,
  type PullRequestSidebarResponse
} from './pull-request-sidebar-query'

/** GitHub answers ten PRs in about two seconds, for the same one point as one. */
export const PR_BATCH_SIZE = 10
// A group's first rows show early; the rest gather while that request runs.
const FIRST_BATCH_SIZE = 3
const BATCH_WINDOW_MS = 15
// Branch lookups come first and take different times; one slow row must not hold the others long.
const GROUP_WINDOW_MS = 3_000

type PendingFirstPage = ReturnType<
  typeof Promise.withResolvers<PullRequestSidebarResponse | undefined>
> & {
  number: number
}
type SidebarBatch = {
  pending: PendingFirstPage[]
  flush: () => void
}
/** Reads that share batches: one goes out once every running member has asked for its PR, or a few
 *  have and no shared request is running. */
type PRReadGroup = {
  running: number
  requests: number
  windowMs: number
  batches: Map<string, SidebarBatch>
}

const UNGROUPED: PRReadGroup = {
  running: Number.POSITIVE_INFINITY,
  requests: 0,
  windowMs: BATCH_WINDOW_MS,
  batches: new Map()
}
const readGroups = new AsyncLocalStorage<PRReadGroup>()

function currentGroup(): PRReadGroup {
  const group = readGroups.getStore()
  // Timers a finished group started still carry its context.
  return group && group.running > 0 ? group : UNGROUPED
}

export function inPRReadGroup(): boolean {
  return currentGroup() !== UNGROUPED
}

function flushWhenReady({ running, requests, batches }: PRReadGroup): void {
  const pending = Array.from(batches.values())
  const asked = pending.reduce((count, batch) => count + batch.pending.length, 0)
  if (asked >= running || (requests === 0 && running < Infinity && asked >= FIRST_BATCH_SIZE)) {
    pending.forEach((batch) => batch.flush())
  }
}

/** Runs PR refreshes side by side so the PR reads they reach go out as one request. */
export async function readPRsTogether(reads: (() => Promise<void>)[]): Promise<void> {
  if (reads.length === 1) {
    // The queue's timer may have started inside a group that is still running.
    return readGroups.exit(reads[0])
  }
  const group: PRReadGroup = {
    running: reads.length,
    requests: 0,
    windowMs: GROUP_WINDOW_MS,
    batches: new Map()
  }
  const results = await Promise.allSettled(
    reads.map((read) =>
      readGroups.run(group, read).finally(() => {
        group.running -= 1
        flushWhenReady(group)
      })
    )
  )
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }
}

function requestFirstPage(
  repository: GitHubRepositoryIdentity,
  number: number,
  options: GhExecOptions,
  executionScope: string
): Promise<PullRequestSidebarResponse | undefined> {
  const key = JSON.stringify([
    executionScope,
    githubRepoIdentityKey(repository),
    codeHostReadExecutionScope(options),
    options.admissionTier
  ])
  const request = { number, ...Promise.withResolvers<PullRequestSidebarResponse | undefined>() }
  const group = currentGroup()
  const existing = group.batches.get(key)
  if (existing) {
    existing.pending.push(request)
    if (existing.pending.length === PR_BATCH_SIZE) {
      existing.flush()
    }
    flushWhenReady(group)
    return request.promise
  }
  const pending = [request]
  const flush = (): void => {
    group.batches.delete(key)
    clearTimeout(timer)
    if (pending.length === 1) {
      pending[0]?.resolve(undefined)
      return
    }
    const read = () =>
      readPullRequestSidebarFirstPages(
        repository,
        pending.map((entry) => entry.number),
        options
      )
    // Members of a group gave up their slots to wait; callers outside one still hold theirs.
    group.requests += 1
    void (group === UNGROUPED ? read() : withOperationSlot('answered', read))
      .finally(() => {
        group.requests -= 1
        flushWhenReady(group)
      })
      .then(
        (pages) => pending.forEach((entry, index) => entry.resolve(pages[index])),
        (error: unknown) => {
          // GitHub can fail the larger query alone; other failures would only repeat for each PR.
          const readAlone = ['server_error', 'unknown'].includes(classifyPRRefreshError(error))
          pending.forEach((entry) => (readAlone ? entry.resolve(undefined) : entry.reject(error)))
        }
      )
  }
  const timer = setTimeout(flush, group.windowMs)
  group.batches.set(key, { pending, flush })
  flushWhenReady(group)
  return request.promise
}

export async function readBatchedPullRequestSidebarQuery(
  repository: GitHubRepositoryIdentity,
  number: number,
  options: GhExecOptions,
  executionScope: string,
  checkPageLimit?: number
) {
  const grouped = inPRReadGroup()
  const response =
    isDefaultGitHubHost(repository.host) && !options.signal
      ? await requestFirstPage(repository, number, options, executionScope)
      : undefined
  const finish = async () => {
    const review =
      response &&
      (await parsePullRequestSidebarResponse(repository, number, options, response, checkPageLimit))
    return review !== undefined
      ? review
      : readPullRequestSidebarQuery(repository, number, options, checkPageLimit)
  }
  // Group members wait here without a slot, so what follows takes its own.
  return grouped ? withOperationSlot('answered', finish) : finish()
}

// Review cards, transport doubles and replies for the GitLab detail read-order tests. The importing
// test file must mock './review-data/gitlab-review-client' so the detail transport is a double.

import { vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { getGitHubPRCacheKey } from '../../../../../shared/github/cache/github-cache-key'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { PRCheckDetail } from '../../../../../shared/github/checks/check-types'
import type { PRInfo } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitLabWorkItemDetails } from '../../../../../shared/gitlab/gitlab-types'
import type { HostedReviewInfo } from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { GitPushTarget } from '../../../../../shared/worktree/types'
import { fetchGitLabMRDetailsForChecks } from './review-data/gitlab-review-client'

type FixtureFields<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends object
    ? { [Key in keyof T]?: FixtureFields<T[Key]> }
    : T

export function testDouble<T>(value: FixtureFields<T>): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each double supplies every field the hooks under test read; the rest of the panel model is unused here.
  return value as T
}

export type TestRepo = {
  id: string
  path: string
  executionHostId: null
  connectionId: string | null
}
export type Route = {
  worktreeId: string
  branch: string
  repo?: TestRepo
  pushTarget?: GitPushTarget | null
  linkedPR?: number
  suppressedGitHubPR?: number
  /** The worktree copy's owning host; a destination with the same review cache key can differ here. */
  copyHostId?: ExecutionHostId
}

export const repoA: TestRepo = {
  id: 'repo-1',
  path: '/fixture/repo',
  executionHostId: null,
  connectionId: null
}
export const routeA: Route = { worktreeId: 'wt-a', branch: 'feature-a' }
export const routeB: Route = { worktreeId: 'wt-b', branch: 'feature-b' }

type TransportArgs = Parameters<typeof fetchGitLabMRDetailsForChecks>[0]
export type TransportCall = {
  args: TransportArgs
  resolve: (details: GitLabWorkItemDetails | null) => void
  reject: (error: unknown) => void
}
type GitHubCall = { resolve: (checks: PRCheckDetail[]) => void }

const transport = vi.mocked(fetchGitLabMRDetailsForChecks)
export const calls: TransportCall[] = []
export const gitHubCalls: GitHubCall[] = []
export const fetchPRChecks = vi.fn(
  () =>
    new Promise<PRCheckDetail[]>((resolve) => {
      gitHubCalls.push({ resolve })
    })
)
const cards = new Map<string, HostedReviewInfo | null>()
export const fetchHostedReviewForBranch = vi.fn(
  async (repoPath: string, branch: string) => cards.get(`${repoPath}::${branch}`) ?? null
)
export const writes: string[] = []

export const noop = (): void => {}

function hostedReviewKey(route: Route): string {
  const repo = route.repo ?? repoA
  return getHostedReviewCacheKey(
    repo.path,
    route.branch,
    null,
    repo.id,
    repo.connectionId,
    repo.executionHostId,
    true
  )
}

function gitHubPRKey(route: Route): string {
  const repo = route.repo ?? repoA
  return getGitHubPRCacheKey(
    repo.path,
    repo.id,
    route.branch,
    null,
    repo.connectionId,
    repo.executionHostId,
    true
  )
}

export function gitLabReview(
  number: number,
  headSha: string,
  project = 'group/project'
): HostedReviewInfo {
  return {
    provider: 'gitlab',
    number,
    headSha,
    state: 'open',
    title: `MR ${number}`,
    url: `https://gitlab.example/${project}/-/merge_requests/${number}`,
    status: 'pending',
    updatedAt: '2026-01-01T00:00:00Z',
    mergeable: 'MERGEABLE'
  }
}

export function publish(route: Route, review: HostedReviewInfo | null): void {
  const repo = route.repo ?? repoA
  cards.set(`${repo.path}::${route.branch}`, review)
  useAppStore.setState((state) => ({
    hostedReviewCache: {
      ...state.hostedReviewCache,
      [hostedReviewKey(route)]: { data: review, fetchedAt: Date.now() }
    }
  }))
}

export function gitHubPR(number: number): PRInfo {
  return {
    number,
    title: `PR ${number}`,
    state: 'open',
    url: `https://github.example/o/r/pull/${number}`,
    checksStatus: 'pending',
    updatedAt: '2026-01-01T00:00:00Z',
    mergeable: 'MERGEABLE',
    headSha: 'gh-sha'
  }
}

export function publishGitHubPR(route: Route, number: number): void {
  const pr = gitHubPR(number)
  useAppStore.setState((state) =>
    testDouble<Partial<ReturnType<typeof useAppStore.getState>>>({
      prCache: { ...state.prCache, [gitHubPRKey(route)]: { data: pr, fetchedAt: Date.now() } }
    })
  )
}

export function details(
  tag: string,
  options: { empty?: boolean; headSha?: string } = {}
): GitLabWorkItemDetails {
  return testDouble<GitLabWorkItemDetails>({
    item: { projectRef: { host: 'gitlab.example', path: `group/${tag}` } },
    body: '',
    headSha: options.headSha ?? 'sha-a',
    comments: options.empty
      ? []
      : [
          {
            id: 1,
            author: 'reviewer',
            authorAvatarUrl: '',
            body: `comment ${tag}`,
            createdAt: '2026-01-01T00:00:00Z',
            url: ''
          }
        ],
    pipeline: options.empty
      ? undefined
      : {
          id: tag.length,
          status: 'success',
          checkStatus: 'success',
          sha: options.headSha ?? 'sha-a'
        },
    pipelineJobs: options.empty
      ? []
      : [
          {
            id: 1,
            name: `job ${tag}`,
            stage: 'test',
            status: 'success',
            webUrl: 'https://gitlab.example/job/1',
            duration: 1
          }
        ]
  })
}

// Lets a settled promise chain (card lookup, transport reply, finally) run to its next await.
export async function flushMicrotasks(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await Promise.resolve()
  }
}

export function transportArgs(
  iid: number,
  repo: TestRepo = repoA,
  background = false
): TransportArgs {
  return {
    repoPath: repo.path,
    repoId: repo.id,
    iid,
    repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
    background
  }
}

/** Every GitLab detail read stays pending until the test settles it, in the order it chooses. */
export function resetTransportFixture(): void {
  calls.length = 0
  gitHubCalls.length = 0
  writes.length = 0
  cards.clear()
  transport.mockReset()
  transport.mockImplementation(
    (args) =>
      new Promise<GitLabWorkItemDetails | null>((resolve, reject) => {
        calls.push({ args, resolve, reject })
      })
  )
  fetchPRChecks.mockClear()
  fetchHostedReviewForBranch.mockClear()
  publish(routeA, gitLabReview(7, 'sha-a'))
}

export function clearReviewStores(): void {
  useAppStore.setState(
    testDouble<Partial<ReturnType<typeof useAppStore.getState>>>({
      hostedReviewCache: {},
      prCache: {}
    })
  )
}

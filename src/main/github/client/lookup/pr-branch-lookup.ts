import { assertRateLimitBudget } from './pr-lookup-rate-limit'
import { selectBranchReview } from '../../../source-control/branch-review-selection'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import type {
  GitHubRepositoryIdentity as OwnerRepo,
  GitHubRepositoryIdentity as GitHubApiRepository
} from '#shared/github/repositories/repository-identity'
import type { ghRepoExecOptions } from '../../repositories/github-repository-identity'
import {
  githubHostExecOptions,
  githubRepositoryWebHost
} from '../../repositories/github-repository-host'

import type { GhExecOptions } from './../github-exec-scope'
import { isRepositoryInaccessibleError } from './../gh-error-predicates'
import {
  PR_BRANCH_LIST_JSON_FIELDS,
  mapRestPullRequest,
  pullRequestMatchesHeadRepository,
  type PullRequestLookupData,
  type PullRequestLookupPolicy,
  type RestPullRequest
} from './pull-request-lookup-data'
import { getPRByNumber } from './pr-number-lookup'
import { lookupPRInFolder } from './folder-pr-lookup'
import type { PRProviderReadOptions } from './shared-pr-provider-reads'
import { revalidateGitHubRestJson } from '../../api/github-rest-revalidation'
import { noteRepositoryRateLimitSpend } from '../../api/rate-limit'

const BRANCH_PR_LOOKUP_PAGE_SIZE = 10

function parseBranchList<T extends { state: string; number: number }>(stdout: string): T[] {
  const parsed: unknown = JSON.parse(stdout)
  if (
    !Array.isArray(parsed) ||
    !parsed.every(
      (row) =>
        row && typeof row.state === 'string' && Number.isInteger(row.number) && row.number > 0
    )
  ) {
    throw new Error('Invalid branch review list')
  }
  return parsed
}

export async function getRestPRForBranch(
  prRepo: GitHubApiRepository,
  headOwner: string,
  branchName: string,
  ghOptions: ReturnType<typeof ghRepoExecOptions>
): Promise<PullRequestLookupData | null> {
  const head = encodeURIComponent(`${headOwner}:${branchName}`)
  const read = async (state: 'all' | 'open', limit: number): Promise<RestPullRequest[]> =>
    parseBranchList<RestPullRequest>(
      await revalidateGitHubRestJson(
        prRepo,
        `repos/${prRepo.owner}/${prRepo.repo}/pulls?head=${head}&state=${state}&per_page=${limit}`,
        ghOptions
      )
    )
  const pr = await selectBranchReview({
    readRecent: () => read('all', BRANCH_PR_LOOKUP_PAGE_SIZE),
    readActive: async () => (await read('open', 1))[0] ?? null,
    isActive: (row) => row.state.toLowerCase() === 'open',
    pageSize: BRANCH_PR_LOOKUP_PAGE_SIZE
  })
  return pr ? mapRestPullRequest(pr) : null
}

export async function getFallbackPRListForBranch(
  prRepo: GitHubApiRepository,
  branchName: string,
  ghOptions: ReturnType<typeof ghRepoExecOptions>
): Promise<PullRequestLookupData | null> {
  const read = async (state: 'all' | 'open', limit: number): Promise<PullRequestLookupData[]> => {
    await assertRateLimitBudget('graphql', prRepo, ghOptions)
    noteRepositoryRateLimitSpend(prRepo, 'graphql', 1, ghOptions)
    const { stdout } = await ghExecFileAsync(
      [
        'pr',
        'list',
        '--repo',
        `${prRepo.owner}/${prRepo.repo}`,
        '--head',
        branchName,
        '--state',
        state,
        '--limit',
        String(limit),
        '--json',
        PR_BRANCH_LIST_JSON_FIELDS
      ],
      { ...ghOptions, ...githubHostExecOptions(prRepo) }
    )
    return parseBranchList<PullRequestLookupData>(stdout)
  }
  const pr = await selectBranchReview({
    readRecent: () => read('all', BRANCH_PR_LOOKUP_PAGE_SIZE),
    readActive: async () => (await read('open', 1))[0] ?? null,
    isActive: (row) => row.state.toLowerCase() === 'open',
    pageSize: BRANCH_PR_LOOKUP_PAGE_SIZE
  })
  // Branch lists paginate PRs, not their nested check contexts.
  return pr ? { ...pr, statusCheckRollup: [], checksUnavailable: true } : null
}

export async function hydrateBranchLookupWithExactPR(
  ownerRepo: OwnerRepo,
  branchData: PullRequestLookupData | null,
  ghOptions: GhExecOptions,
  executionScope: string,
  reads: PRProviderReadOptions = {}
): Promise<PullRequestLookupData | null> {
  if (!branchData) {
    return null
  }
  try {
    const exact = await getPRByNumber(
      ownerRepo,
      branchData.number,
      ghOptions,
      executionScope,
      branchData,
      reads
    )
    return exact ?? branchData
  } catch {
    return branchData
  }
}

type BranchLookupArgs = {
  candidates: OwnerRepo[]
  headRepo: OwnerRepo | null
  branchName: string
  ghOptions: GhExecOptions
  executionScope: string
  policy?: PullRequestLookupPolicy
  reads?: PRProviderReadOptions
}

/** The candidate's PR with exact details, or null when the caller's rules or its head repository rule it out. */
async function hydrateAcceptedPR(
  args: BranchLookupArgs,
  candidate: OwnerRepo,
  branchData: PullRequestLookupData | null
): Promise<PullRequestLookupData | null> {
  // Cheap branch discovery needs exact hydration for review, queue and auto-merge metadata.
  const data = await hydrateBranchLookupWithExactPR(
    candidate,
    branchData,
    args.ghOptions,
    args.executionScope,
    args.reads
  )
  return data &&
    (!args.policy || (await args.policy.accepts(data, candidate))) &&
    pullRequestMatchesHeadRepository(data, candidate, args.headRepo)
    ? data
    : null
}

export async function lookupPRByBranchName(args: BranchLookupArgs): Promise<{
  data: PullRequestLookupData | null
  dataRepo: OwnerRepo | null
  pendingError?: unknown
}> {
  if (args.candidates.length > 0) {
    let pendingError: unknown
    let hasPendingError = false
    for (const candidate of args.candidates) {
      if (
        args.headRepo &&
        githubRepositoryWebHost(candidate).trim().toLowerCase() !==
          githubRepositoryWebHost(args.headRepo).trim().toLowerCase()
      ) {
        continue
      }
      try {
        const branchData = args.headRepo
          ? await getRestPRForBranch(
              candidate,
              args.headRepo.owner,
              args.branchName,
              args.ghOptions
            )
          : await getFallbackPRListForBranch(candidate, args.branchName, args.ghOptions)
        const data = await hydrateAcceptedPR(args, candidate, branchData)
        if (data) {
          return { data, dataRepo: candidate, ...(hasPendingError ? { pendingError } : {}) }
        }
      } catch (err) {
        // A deleted or private upstream must not hide the review on the next candidate.
        if (args.headRepo && !isRepositoryInaccessibleError(err)) {
          throw err
        }
        if (!hasPendingError) {
          pendingError = err
          hasPendingError = true
        }
        if (args.headRepo) {
          continue
        }
        try {
          const branchData = await getRestPRForBranch(
            candidate,
            candidate.owner,
            args.branchName,
            args.ghOptions
          )
          const data = await hydrateAcceptedPR(args, candidate, branchData)
          if (data) {
            return { data, dataRepo: candidate }
          }
        } catch (retryErr) {
          if (!hasPendingError) {
            pendingError = retryErr
            hasPendingError = true
          }
        }
      }
    }
    // Ambiguous fork-list failures still permit exact fallback-number recovery.
    return hasPendingError
      ? { data: null, dataRepo: null, pendingError }
      : { data: null, dataRepo: null }
  }

  return lookupPRInFolder(args.branchName, args)
}

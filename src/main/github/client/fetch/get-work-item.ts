import {
  withGitHubRepoExecution,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import type { IssueSourcePreference } from '#shared/repository/repo-types'
import {
  GITHUB_PREVIEW_REFUSED,
  type GitHubPreviewRefused
} from '#shared/github/work-items/work-item-preview-refusal'
import { acquire, release, hasSpareSlot } from '../../execution/github-operation-slots'
import { classifyGhError } from '../../api/gh-error-classification'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'

import { resolveIssueGitHubApiRepositorySource } from '../../repositories/github-api-repository'
import { resolveGitHubWorkItemLinkRepository } from '../../repositories/github-work-item-link-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import { errorMessage } from '#shared/errors/error-message'
import type { MainWorkItem } from './../map/work-item-field-coercion'
import {
  getIssueDetailsViaGraphQL,
  type CollapsedIssueDetails
} from '../../issues/issue-work-item-details'
import {
  fetchIssueWorkItem,
  fetchPullRequestWorkItem,
  fetchPullRequestWorkItemFromCandidates,
  type PRWorkItemReadOptions
} from './work-item-fetch'
import { fetchWorkItemPreview } from './work-item-preview'

function classifyLookupFailure(stderr: string): string {
  // A deleted issue. No fallback: a fork's PR with its number is another item.
  if (/http 410/i.test(stderr)) {
    return 'gone'
  }
  // gh's words for a repo with no remote, or none on a host it is signed in to.
  return /known GitHub host|no git remotes found/i.test(stderr)
    ? 'not_github'
    : classifyGhError(stderr).type
}

export async function getWorkItem(
  repoPath: string,
  number: number,
  type?: 'issue' | 'pr',
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  preference?: IssueSourcePreference,
  options: PRWorkItemReadOptions = {}
): Promise<MainWorkItem | null> {
  const { item } = await getWorkItemWithRepository(
    repoPath,
    number,
    type,
    connectionId,
    localGitOptions,
    preference,
    options
  )
  return item
}

export type WorkItemRepositoryLookup = {
  item: MainWorkItem | null
  repository: GitHubApiRepository | null
  issueDetails?: CollapsedIssueDetails | null
  refused?: boolean
}

export async function getWorkItemWithRepository(
  repoPath: string,
  number: number,
  type?: 'issue' | 'pr',
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  preference?: IssueSourcePreference,
  {
    rejectOnFailure = false,
    includeIssueDetails = false,
    ...readOptions
  }: PRWorkItemReadOptions & { includeIssueDetails?: boolean } = {}
): Promise<WorkItemRepositoryLookup> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    await acquire()
    try {
      // Number-based issue lookup must honor the same selected source as its list.
      if (type === 'issue') {
        const { source } = await resolveIssueGitHubApiRepositorySource(
          repoPath,
          preference,
          connectionId,
          localGitOptions
        )
        // Explicit origin cannot fall back to ambient gh repository discovery.
        if (!source && preference === 'origin') {
          return { item: null, repository: null }
        }
        const issueDetails =
          includeIssueDetails && source
            ? await getIssueDetailsViaGraphQL(
                repoPath,
                number,
                source,
                connectionId,
                localGitOptions,
                true
              )
            : undefined
        return {
          item:
            issueDetails?.item ??
            (await fetchIssueWorkItem(repoPath, source, number, connectionId, localGitOptions)),
          repository: source,
          ...(includeIssueDetails ? { issueDetails } : {})
        }
      }
      if (type === 'pr') {
        return {
          item: await fetchPullRequestWorkItemFromCandidates(
            repoPath,
            number,
            connectionId,
            localGitOptions,
            preference,
            { ...readOptions, rejectOnFailure }
          ),
          repository: null
        }
      }

      try {
        const { source } = await resolveIssueGitHubApiRepositorySource(
          repoPath,
          preference,
          connectionId,
          localGitOptions
        )
        if (source || preference !== 'origin') {
          const issue = await fetchIssueWorkItem(
            repoPath,
            source,
            number,
            connectionId,
            localGitOptions
          )
          if (issue) {
            return { item: issue, repository: source }
          }
        }
      } catch (err) {
        // Only genuine issue 404s permit trying a same-number PR; preserve transient failures.
        const stderr = errorMessage(err)
        if (classifyGhError(stderr).type !== 'not_found') {
          throw err
        }
      }
      return {
        item: await fetchPullRequestWorkItemFromCandidates(
          repoPath,
          number,
          connectionId,
          localGitOptions,
          preference,
          { ...readOptions, rejectOnFailure }
        ),
        repository: null
      }
    } catch (err) {
      if (rejectOnFailure) {
        const stderr = extractExecError(err).stderr || (err instanceof Error ? err.message : '')
        const failure = classifyLookupFailure(stderr)
        if (failure !== 'not_found') {
          throw new Error(`GitHub lookup failed: ${failure}`)
        }
      }
      return { item: null, repository: null }
    } finally {
      release()
    }
  })
}

export type WorkItemByOwnerRepoOptions = {
  preview?: boolean
  speculative?: boolean
  previewSignal?: AbortSignal
  omitMergeSettings?: boolean
}

export async function getWorkItemByOwnerRepo(
  repoPath: string,
  ownerRepo: GitHubApiRepository,
  number: number,
  type: 'issue' | 'pr',
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  options: WorkItemByOwnerRepoOptions = {}
): Promise<MainWorkItem | GitHubPreviewRefused | null> {
  const { item, refused } = await getWorkItemWithExactRepository(
    repoPath,
    ownerRepo,
    number,
    type,
    connectionId,
    localGitOptions,
    { ...options, rejectOnFailure: !options.preview }
  )
  return refused ? GITHUB_PREVIEW_REFUSED : item
}

export async function getWorkItemWithExactRepository(
  repoPath: string,
  ownerRepo: GitHubApiRepository,
  number: number,
  type: 'issue' | 'pr',
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  options: PRWorkItemReadOptions &
    WorkItemByOwnerRepoOptions & {
      issueDetails?: { fresh: boolean }
    } = {}
): Promise<WorkItemRepositoryLookup> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    const speculative = options.preview && options.speculative
    const signal = options.preview ? options.previewSignal : undefined
    if (signal?.aborted || (speculative && !hasSpareSlot())) {
      return { item: null, repository: null, refused: true }
    }
    const matchedRepository = await resolveGitHubWorkItemLinkRepository(
      repoPath,
      ownerRepo,
      { allowSameHost: options.preview },
      connectionId,
      localGitOptions
    )
    if (!matchedRepository) {
      return { item: null, repository: null }
    }
    if (signal?.aborted || (speculative && !hasSpareSlot())) {
      return { item: null, repository: null, refused: true }
    }
    await acquire(signal)
    try {
      if (options.preview) {
        return {
          item: await fetchWorkItemPreview(
            repoPath,
            matchedRepository,
            number,
            type,
            connectionId,
            localGitOptions,
            signal
          ),
          repository: matchedRepository
        }
      }
      if (type === 'issue') {
        const issueDetails = options.issueDetails
          ? await getIssueDetailsViaGraphQL(
              repoPath,
              number,
              matchedRepository,
              connectionId,
              localGitOptions,
              true,
              options.issueDetails.fresh
            )
          : undefined
        return {
          item:
            issueDetails?.item ??
            (await fetchIssueWorkItem(
              repoPath,
              matchedRepository,
              number,
              connectionId,
              localGitOptions
            )),
          repository: matchedRepository,
          issueDetails
        }
      }
      return {
        item: await fetchPullRequestWorkItem(
          repoPath,
          matchedRepository,
          number,
          connectionId,
          localGitOptions,
          options
        ),
        repository: matchedRepository
      }
    } catch (err) {
      // Only the failure class is logged: stderr and the command line name the repository.
      const stderr = extractExecError(err).stderr || (err instanceof Error ? err.message : '')
      const failure = classifyGhError(stderr).type
      if (options.rejectOnFailure && failure !== 'not_found') {
        throw new Error(`GitHub lookup failed: ${failure}`)
      }
      console.warn(
        `getWorkItemByOwnerRepo ${options.preview ? 'preview' : type} lookup failed: ${failure}`
      )
      return { item: null, repository: null }
    } finally {
      release()
    }
  })
}

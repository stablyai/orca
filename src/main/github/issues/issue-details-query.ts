import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { GitHubAssignableUser } from '../../../shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../shared/github/repositories/repository-identity'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { noteRepositoryRateLimitSpend } from '../api/rate-limit'
import { removeFailedGitHubBodyHtml } from '../attachments/body-image-urls'
import type { GitHubRepoExecOptions } from '../repositories/github-api-repository'
import type { GraphQLIssueClosedEvent } from './issue-timeline'

const COMMENTS_PAGE = (after: string) => `comments(first: 100${after}) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          databaseId
          body
          bodyHTML
          createdAt
          url
          viewerDidAuthor
          isMinimized
          minimizedReason
          author {
            login
            avatarUrl(size: 48)
            ... on Bot { __typename }
          }
        }
      }`

export const ISSUE_DETAILS_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $includeItem: Boolean!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      number @include(if: $includeItem) title @include(if: $includeItem)
      state @include(if: $includeItem)
      stateReason @include(if: $includeItem)
      url @include(if: $includeItem)
      updatedAt @include(if: $includeItem)
      author @include(if: $includeItem) { __typename login avatarUrl(size: 48) }
      labels(first: 100) @include(if: $includeItem) {
        nodes { name color }
        pageInfo { hasNextPage }
      }
      body
      bodyHTML
      assignees(first: 50) {
        nodes { login avatarUrl(size: 48) ... on User { name } }
        pageInfo { hasNextPage }
      }
      participants(first: 100) {
        nodes { login avatarUrl(size: 48) ... on User { name } }
      }
      ${COMMENTS_PAGE('')}
      timelineItems(itemTypes: [CLOSED_EVENT], last: 50) {
        nodes {
          ... on ClosedEvent {
            id
            stateReason
            closer { ... on PullRequest { number title url } }
          }
        }
      }
    }
  }
}`

export const ISSUE_COMMENTS_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      ${COMMENTS_PAGE(', after: $cursor')}
    }
  }
}`

export const issueItemSchema = lazyZodSchema(() =>
  z.object({
    number: z.number().int().positive(),
    title: z.string(),
    state: z.enum(['OPEN', 'CLOSED']),
    stateReason: z.string().nullable().optional(),
    url: z.string(),
    updatedAt: z.string(),
    author: z
      .object({ __typename: z.string(), login: z.string(), avatarUrl: z.string() })
      .nullable(),
    assignees: z.object({
      nodes: z.array(z.object({ login: z.string().min(1) })),
      pageInfo: z.object({ hasNextPage: z.literal(false) })
    }),
    labels: z.object({
      nodes: z.array(z.object({ name: z.string(), color: z.string().nullish() })),
      pageInfo: z.object({ hasNextPage: z.literal(false) })
    })
  })
)

type GraphQLIssueDetailsResponse = {
  data?: {
    repository?: {
      issue?: {
        body?: string | null
        bodyHTML?: unknown
        assignees?: { nodes?: (Partial<GitHubAssignableUser> | null)[] | null }
        participants?: { nodes?: GitHubAssignableUser[] }
        comments?: {
          pageInfo?: { hasNextPage: boolean; endCursor: string | null }
          nodes: ({
            id: string
            databaseId?: number | null
            body?: string | null
            bodyHTML?: unknown
            createdAt?: string | null
            url?: string | null
            viewerDidAuthor?: boolean | null
            isMinimized?: boolean | null
            minimizedReason?: string | null
            author?: {
              login?: string | null
              avatarUrl?: string | null
              __typename?: string
            } | null
          } | null)[]
        }
        timelineItems?: { nodes?: (GraphQLIssueClosedEvent | null)[] | null } | null
      } | null
    } | null
  }
  errors?: { message?: string; path?: unknown }[]
}

/** The closing PR can sit in a repository this account cannot read; the issue itself is still complete. */
function issueDetailsErrors({ data, errors }: GraphQLIssueDetailsResponse) {
  return removeFailedGitHubBodyHtml(data, errors)?.filter(
    ({ path }) => !(Array.isArray(path) && path[1] === 'issue' && path[2] === 'timelineItems')
  )
}

export async function queryIssue(
  repository: GitHubApiRepository,
  issueNumber: number,
  ghOptions: GitHubRepoExecOptions,
  query: string,
  ...variables: string[]
) {
  noteRepositoryRateLimitSpend(repository, 'graphql', 1, ghOptions)
  let stdout: string
  let rejected = false
  try {
    ;({ stdout } = await ghExecFileAsync(
      [
        'api',
        'graphql',
        '-f',
        `query=${query}`,
        '-f',
        `owner=${repository.owner}`,
        '-f',
        `repo=${repository.repo}`,
        '-F',
        `number=${issueNumber}`,
        ...variables
      ],
      ghOptions
    ))
  } catch (error) {
    stdout = extractExecError(error).stdout
    rejected = true
  }
  const parsed: GraphQLIssueDetailsResponse = JSON.parse(stdout)
  const errors = issueDetailsErrors(parsed)
  if (errors?.length || (rejected && !parsed.errors?.length)) {
    return null
  }
  return parsed.data?.repository?.issue
}

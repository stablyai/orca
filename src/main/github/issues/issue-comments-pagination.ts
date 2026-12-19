import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { GITHUB_BODY_MEDIA_TYPE, removeFailedGitHubBodyHtml } from '../attachments/body-image-urls'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../api/rate-limit'
import type { GitHubRepoExecOptions } from '../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../shared/github/repositories/repository-identity'
import {
  ISSUE_COMMENTS_PAGE_QUERY,
  type GraphQLIssueCommentNode,
  type GraphQLIssueDetailsResponse
} from './issue-details-query'

const MAX_ISSUE_COMMENT_PAGES = 50
const REST_COMMENT_PAGE_SIZE = 100

type RestIssueComment = {
  id: number
  user: { login: string; avatar_url: string; type?: string } | null
  body: string
  body_html?: unknown
  created_at: string
  html_url: string
}

export async function fetchRestIssueComments(
  repository: GitHubApiRepository,
  issueNumber: number,
  ghOptions: GitHubRepoExecOptions,
  fresh: boolean
): Promise<RestIssueComment[]> {
  const comments: RestIssueComment[] = []
  try {
    for (let page = 1; ; page += 1) {
      if (page > 1 && repositoryRateLimitGuard(repository, 'core', ghOptions).blocked) {
        throw new Error('GitHub comments unavailable')
      }
      noteRepositoryRateLimitSpend(repository, 'core', 1, ghOptions)
      const { stdout } = await ghExecFileAsync(
        [
          'api',
          '-H',
          GITHUB_BODY_MEDIA_TYPE,
          `repos/${repository.owner}/${repository.repo}/issues/${issueNumber}/comments?per_page=${REST_COMMENT_PAGE_SIZE}&page=${page}`
        ],
        ghOptions
      )
      const pageComments: RestIssueComment[] = JSON.parse(stdout)
      if (
        !Array.isArray(pageComments) ||
        pageComments.some((comment) => typeof comment?.id !== 'number')
      ) {
        throw new Error('GitHub comments unavailable')
      }
      comments.push(...pageComments)
      if (pageComments.length < REST_COMMENT_PAGE_SIZE) {
        break
      }
    }
  } catch (error) {
    if (fresh) {
      throw error
    }
  }
  return comments
}

export async function runIssueGraphqlQuery(
  args: string[],
  ghOptions: GitHubRepoExecOptions
): Promise<GraphQLIssueDetailsResponse['data'] | null> {
  let stdout: string
  let rejected = false
  try {
    ;({ stdout } = await ghExecFileAsync(args, ghOptions))
  } catch (error) {
    stdout = extractExecError(error).stdout
    rejected = true
  }
  const parsed: GraphQLIssueDetailsResponse = JSON.parse(stdout)
  const errors = removeFailedGitHubBodyHtml(parsed.data, parsed.errors)
  if (errors?.length || (rejected && !parsed.errors?.length)) {
    return null
  }
  return parsed.data ?? null
}

type IssueCommentsConnection = NonNullable<
  NonNullable<NonNullable<GraphQLIssueDetailsResponse['data']>['repository']>['issue']
>['comments']

export async function paginateIssueComments(
  initialComments: IssueCommentsConnection,
  repository: GitHubApiRepository,
  issueNumber: number,
  ghOptions: GitHubRepoExecOptions,
  fresh: boolean
): Promise<GraphQLIssueCommentNode[] | null> {
  if (fresh && !Array.isArray(initialComments?.nodes)) {
    return null
  }
  const allNodes: GraphQLIssueCommentNode[] = []
  const seenIds = new Set<number>()
  const appendCommentNodes = (nodes: (GraphQLIssueCommentNode | null)[] | undefined): void => {
    for (const comment of nodes ?? []) {
      if (!comment) {
        continue
      }
      if (typeof comment.databaseId === 'number') {
        if (seenIds.has(comment.databaseId)) {
          continue
        }
        seenIds.add(comment.databaseId)
      }
      allNodes.push(comment)
    }
  }
  const seenCursors = new Set<string>()
  let pageCount = 1
  let comments = initialComments

  for (;;) {
    const pageInfo = comments?.pageInfo
    const cursor = pageInfo?.endCursor
    if (
      typeof pageInfo?.hasNextPage !== 'boolean' ||
      (cursor !== undefined && cursor !== null && typeof cursor !== 'string')
    ) {
      return null
    }
    appendCommentNodes(comments?.nodes)
    if (!pageInfo.hasNextPage) {
      return allNodes
    }
    if (!cursor || seenCursors.has(cursor) || pageCount >= MAX_ISSUE_COMMENT_PAGES) {
      return null
    }
    seenCursors.add(cursor)
    pageCount += 1

    if (repositoryRateLimitGuard(repository, 'graphql', ghOptions).blocked) {
      return null
    }
    noteRepositoryRateLimitSpend(repository, 'graphql', 1, ghOptions)
    const data = await runIssueGraphqlQuery(
      [
        'api',
        'graphql',
        '-f',
        `query=${ISSUE_COMMENTS_PAGE_QUERY}`,
        '-f',
        `owner=${repository.owner}`,
        '-f',
        `repo=${repository.repo}`,
        '-F',
        `number=${issueNumber}`,
        '-f',
        `after=${cursor}`
      ],
      ghOptions
    )
    const nextComments = data?.repository?.issue?.comments
    if (!nextComments || !Array.isArray(nextComments.nodes)) {
      return null
    }
    comments = nextComments
  }
}

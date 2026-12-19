import { z } from 'zod'
import type { ParsedTaskQuery } from '../../../../shared/work-items/task-query'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { withGitHubOperationSlot } from '../../execution/github-operation-slots'
import type { LocalGitExecOptions } from '../../repositories/github-repository-identity'
import type { GitHubRepositoryIdentity as OwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import { noteRepositoryRateLimitSpend } from '../../api/rate-limit'
import type { GitHubRepoExecOptions } from '../../repositories/github-api-repository'
import { fetchIssueWorkItem } from '../fetch/work-item-fetch'
import { mapIssueWorkItem } from '../map/work-item'
import { restIssueActor } from '../map/issue-actor'
import type { MainWorkItem } from '../map/work-item-field-coercion'
import { buildWorkItemListRequest } from './work-item-list-request'
import { buildSearchQueryString } from './work-item-search-query'
import { searchWorkItemPage, usesGraphqlWorkItemSearch } from './work-item-search-page'

type Actor = { __typename?: string; login: string; avatarUrl?: string }
type IssueNode = {
  __typename: string
  number: number
  title: string
  state: string
  stateReason?: string | null
  url: string
  createdAt: string
  updatedAt: string
  author: Actor | null
  labels: { nodes: { name: string; color?: string | null }[]; pageInfo: { hasNextPage: boolean } }
  assignees: { nodes: Actor[]; pageInfo: { hasNextPage: boolean } }
  issueDependenciesSummary?: { blockedBy: number } | null
}
const ISSUE_NODE_SELECTION = `__typename ... on Issue {
  number title state stateReason url createdAt updatedAt
  author { __typename login avatarUrl }
  issueDependenciesSummary { blockedBy }
  labels(first: 100) { nodes { name color } pageInfo { hasNextPage } }
  assignees(first: 100) { nodes { __typename login avatarUrl } pageInfo { hasNextPage } }
}`

export async function listIssueWorkItemPage(args: {
  repoPath: string
  ownerRepo: OwnerRepo
  query: ParsedTaskQuery
  limit: number
  page: number
  options: GitHubRepoExecOptions
  connectionId?: string | null
  localGitOptions?: LocalGitExecOptions
  noCache?: boolean
}): Promise<MainWorkItem[]> {
  const preferGraphql = usesGraphqlWorkItemSearch(args.ownerRepo, args.options)
  const options = preferGraphql
    ? { ...args.options, env: { ...(args.options.env ?? process.env) } }
    : args.options
  if (preferGraphql) {
    try {
      const nodes = await searchWorkItemPage<IssueNode>({
        search: buildSearchQueryString(args.ownerRepo, { ...args.query, scope: 'issue' }),
        nodeSelection: ISSUE_NODE_SELECTION,
        limit: args.limit,
        page: args.page,
        options,
        noCache: args.noCache
      })
      const items: MainWorkItem[] = []
      for (const node of nodes) {
        if (!node || node.__typename !== 'Issue') {
          throw new Error('GitHub issue search response missing issue')
        }
        if (
          !Number.isSafeInteger(node.number) ||
          node.number <= 0 ||
          typeof node.title !== 'string' ||
          typeof node.url !== 'string' ||
          typeof node.updatedAt !== 'string' ||
          !['OPEN', 'CLOSED'].includes(node.state)
        ) {
          throw new Error('GitHub issue search response missing fields')
        }
        if (!node.labels?.pageInfo || !node.assignees?.pageInfo) {
          throw new Error('GitHub issue search response missing association completeness')
        }
        if (node.labels.pageInfo.hasNextPage || node.assignees.pageInfo.hasNextPage) {
          const complete = await withGitHubOperationSlot(() =>
            fetchIssueWorkItem(
              args.repoPath,
              args.ownerRepo,
              node.number,
              args.connectionId,
              args.localGitOptions,
              options.env
            )
          )
          if (!complete) {
            throw new Error('GitHub issue detail response missing issue')
          }
          items.push(complete)
          continue
        }
        items.push(
          mapIssueWorkItem(
            {
              ...node,
              state: node.state.toLowerCase(),
              user: restIssueActor(node.author),
              labels: node.labels.nodes,
              assignees: node.assignees.nodes.map(restIssueActor)
            },
            args.ownerRepo
          )
        )
      }
      return items
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw error
      }
      // REST retains exact search semantics when GraphQL is unavailable for this credential.
    }
  }
  const request = buildWorkItemListRequest({ kind: 'issue', ...args })
  if (args.noCache) {
    request.args.splice(1, 2)
  }
  // Record the spend before the slot frees, so a queued count's budget check sees it, as on main.
  const { stdout } = await withGitHubOperationSlot(async () => {
    const result = await ghExecFileAsync(request.args, options)
    noteRepositoryRateLimitSpend(args.ownerRepo, 'search', 1, options)
    return result
  })
  return z
    .array(z.record(z.string(), z.unknown()))
    .parse(JSON.parse(stdout))
    .filter((item) => !('pull_request' in item))
    .map((item) => mapIssueWorkItem(item, args.ownerRepo))
}

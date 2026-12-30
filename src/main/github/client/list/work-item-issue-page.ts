import { z } from 'zod'
import type { ParsedTaskQuery } from '../../../../shared/work-items/task-query'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import type { LocalGitExecOptions } from '../../repositories/github-repository-identity'
import type { GitHubRepositoryIdentity as OwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import { noteRepositoryRateLimitSpend } from '../../api/rate-limit'
import type { GitHubRepoExecOptions } from '../../repositories/github-api-repository'
import { fetchIssueWorkItem } from '../fetch/work-item-fetch'
import { mapIssueWorkItem } from '../map/work-item'
import { restIssueActor } from '../map/issue-actor'
import type { MainWorkItem } from '../map/work-item-field-coercion'
import { buildWorkItemListRequest, type WorkItemRestGate } from './work-item-list-request'
import { buildWorkItemSearch, type WorkItemListSort } from './work-item-search-query'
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
  skipExhausted?: boolean
  runRest?: WorkItemRestGate
  sort?: WorkItemListSort
}): Promise<MainWorkItem[]> {
  const preferGraphql = usesGraphqlWorkItemSearch(args.ownerRepo, args.options)
  const options = preferGraphql
    ? { ...args.options, env: { ...(args.options.env ?? process.env) } }
    : args.options
  if (preferGraphql) {
    try {
      const { search, advanced } = buildWorkItemSearch(args.ownerRepo, {
        ...args.query,
        scope: 'issue'
      })
      const { nodes, acceptEnd } = await searchWorkItemPage<IssueNode>({
        search,
        repository: args.ownerRepo,
        searchType: advanced ? 'ISSUE_ADVANCED' : 'ISSUE',
        nodeSelection: ISSUE_NODE_SELECTION,
        limit: args.limit,
        page: args.page,
        options,
        noCache: args.noCache,
        skipExhausted: args.skipExhausted,
        sort: args.sort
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
          const fetchComplete = () =>
            fetchIssueWorkItem(
              args.repoPath,
              args.ownerRepo,
              node.number,
              args.connectionId,
              args.localGitOptions,
              options.env
            )
          const complete = await (args.runRest ? args.runRest(fetchComplete) : fetchComplete())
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
      acceptEnd?.()
      return items
    } catch (error) {
      if (
        error instanceof Error &&
        // REST search reports a hidden repository only as a bare 422, so keep this clearer error.
        (error.name === 'AbortError' || error.message.includes('Could not resolve to a Repository'))
      ) {
        throw error
      }
      // REST retains exact search semantics when GraphQL is unavailable for this credential.
    }
  }
  const request = buildWorkItemListRequest({ kind: 'issue', ...args })
  if (args.noCache) {
    request.args.splice(1, 2)
  }
  const runRest = () => ghExecFileAsync(request.args, options)
  const { stdout } = await (args.runRest ? args.runRest(runRest) : runRest())
  noteRepositoryRateLimitSpend(args.ownerRepo, 'search', 1, options)
  return z
    .array(z.record(z.string(), z.unknown()))
    .parse(JSON.parse(stdout))
    .filter((item) => !('pull_request' in item))
    .map((item) => mapIssueWorkItem(item, args.ownerRepo))
}

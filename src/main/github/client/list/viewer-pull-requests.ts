import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  isViewerPullRequestQuery,
  VIEWER_PULL_REQUEST_QUERY_REQUIRED_MESSAGE,
  type ViewerPullRequestsResult
} from '../../../../shared/github/work-items/viewer-pull-requests'
import { isGitHubWorkItemsQueryTooLarge } from '../../../../shared/github/work-items/work-items-query-bounds'
import type { IssueSourcePreference } from '../../../../shared/repository/repo-types'
import { parseTaskQuery } from '../../../../shared/work-items/task-query'
import { acquire, release } from '../../execution/github-operation-slots'
import {
  ghRepoExecOptions,
  githubRepoContext,
  withGitHubRepoExecution,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import { normalizeWorkItemPage, resolvePrWorkItemSource } from './work-item-list-request'
import { mapPullRequestSearchNode, PR_NODE_SELECTION, prNodeSchema } from './work-item-pr-page'
import { buildWorkItemSearch } from './work-item-search-query'
import { searchWorkItemPage, usesGraphqlWorkItemSearch } from './work-item-search-page'

const VIEWER_PR_NODE_SELECTION = `${PR_NODE_SELECTION} ... on PullRequest { repository { name owner { login } } }`
const viewerPrNodeSchema = lazyZodSchema(() =>
  prNodeSchema.extend({
    repository: z.object({ name: z.string(), owner: z.object({ login: z.string() }) })
  })
)
const DEFAULT_VIEWER_PR_PAGE_SIZE = 25

/** The viewer's pull requests in every repository, read as the project's GitHub account on its host. */
export async function listViewerPullRequests(
  repoPath: string,
  args: { query: string; limit?: number; page?: number; noCache?: boolean },
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ViewerPullRequestsResult> {
  return withGitHubRepoExecution(repoPath, connectionId, localGitOptions, async () => {
    const query = args.query.trim()
    if (isGitHubWorkItemsQueryTooLarge(query)) {
      throw new Error(VIEWER_PULL_REQUEST_QUERY_REQUIRED_MESSAGE)
    }
    const parsed = parseTaskQuery(query)
    if (!isViewerPullRequestQuery(parsed)) {
      throw new Error(VIEWER_PULL_REQUEST_QUERY_REQUIRED_MESSAGE)
    }
    // The project only picks the account, host and runtime; its repository is not a filter.
    const { source } = await resolvePrWorkItemSource(
      repoPath,
      preference,
      connectionId,
      localGitOptions
    )
    if (!source) {
      return { host: null, items: [] }
    }
    const host = source.host ?? 'github.com'
    const options = {
      ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
      // Pin github.com too so an inherited GH_HOST cannot redirect the search.
      host
    }
    const limit =
      typeof args.limit === 'number' && Number.isSafeInteger(args.limit) && args.limit > 0
        ? Math.min(args.limit, 100)
        : DEFAULT_VIEWER_PR_PAGE_SIZE
    // Enterprise servers may predate advanced search; the anchored query works in legacy search too.
    const { search, advanced } = buildWorkItemSearch(
      null,
      { ...parsed, scope: 'pr' },
      { advanced: usesGraphqlWorkItemSearch(source, options) }
    )
    await acquire()
    try {
      const { nodes, acceptEnd } = await searchWorkItemPage({
        search: `${search} archived:false`,
        searchType: advanced ? 'ISSUE_ADVANCED' : 'ISSUE',
        nodeSelection: VIEWER_PR_NODE_SELECTION,
        limit,
        page: normalizeWorkItemPage(args.page),
        options,
        noCache: args.noCache
      })
      const items = z
        .array(viewerPrNodeSchema)
        .parse(nodes)
        .map((node) =>
          mapPullRequestSearchNode(node, {
            owner: node.repository.owner.login,
            repo: node.repository.name,
            ...(source.host ? { host: source.host } : {})
          })
        )
      acceptEnd?.()
      return { host, items }
    } finally {
      release()
    }
  })
}

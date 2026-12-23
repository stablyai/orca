import type { QuiboOwnPullRequests } from '../../shared/quibo/own-pull-requests'
import type { QuiboListOwnPullRequestsArgs } from '../../shared/rpc-contract/quibo/control-room-params'
import { parseTaskQuery } from '../../shared/work-items/task-query'
import { hydrateWorkItemRepositoryMergeMetadata } from '../github/client/detect/hydrate-work-item-merge-metadata'
import { listPullRequestWorkItemPage } from '../github/client/list/work-item-pr-page'
import { githubReadProblem } from './github-repositories'

/** One repository's pull requests, read with this computer's GitHub CLI login. */
export async function listQuiboOwnPullRequests({
  repository,
  query,
  limit,
  noCache,
  ghAccount
}: QuiboListOwnPullRequestsArgs): Promise<QuiboOwnPullRequests> {
  const [host, owner, repo] = repository.split('/')
  const ownerRepo = { owner, repo, ...(host === 'github.com' ? {} : { host }) }
  const options = { host, ghAccount }
  try {
    const items = await listPullRequestWorkItemPage({
      ownerRepo,
      query: parseTaskQuery(query),
      limit,
      page: 1,
      options,
      noCache
    })
    return {
      status: 'ready',
      items: await hydrateWorkItemRepositoryMergeMetadata(items, ownerRepo, options)
    }
  } catch (error) {
    return githubReadProblem(error)
  }
}

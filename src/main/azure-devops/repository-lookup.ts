import {
  readReviewPushRepoNames,
  type ReviewPushRepoArgs
} from '../source-control/review-push-repo-names'
import { requestAzureDevOpsJson } from './azure-devops-api-request'
import { parseAzureDevOpsRepoRef, type AzureDevOpsRepoRef } from './repository-ref'

type RawAzureDevOpsRepository = {
  id?: string | null
  name?: string | null
  webUrl?: string | null
  _links?: {
    web?: {
      href?: string | null
    } | null
  } | null
}

export async function getRepository(
  repo: AzureDevOpsRepoRef
): Promise<{ id: string | null; idOrName: string; webBaseUrl: string }> {
  const raw = await requestAzureDevOpsJson<RawAzureDevOpsRepository>(
    repo,
    `/_apis/git/repositories/${encodeURIComponent(repo.repository)}`
  )
  if (!raw) {
    return { id: null, idOrName: repo.repository, webBaseUrl: repo.webBaseUrl }
  }
  const id = raw.id?.trim().toLowerCase() || null
  return {
    id,
    idOrName: id ?? repo.repository,
    webBaseUrl: raw.webUrl ?? raw._links?.web?.href ?? repo.webBaseUrl
  }
}

/** IDs of the other repositories the branch pushes to, or null when any of them is unreadable. */
export async function readPushRepositoryIds(
  repo: AzureDevOpsRepoRef,
  args: ReviewPushRepoArgs
): Promise<readonly string[] | null> {
  const urls = await readReviewPushRepoNames(
    args,
    (url) => parseAzureDevOpsRepoRef(url)?.webBaseUrl ?? null
  )
  if (!urls) {
    return null
  }
  const repoBaseLower = repo.webBaseUrl.toLowerCase()
  const repoOrigin = new URL(repo.webBaseUrl).origin
  const pushRepos: NonNullable<ReturnType<typeof parseAzureDevOpsRepoRef>>[] = []
  for (const url of new Set(urls)) {
    if (url === repoBaseLower) {
      continue
    }
    const pushRepo = parseAzureDevOpsRepoRef(url)
    // The token belongs to the origin's server; never send it to another push host.
    const sameServer = new URL(url).origin === repoOrigin
    if (!pushRepo || !sameServer) {
      return null
    }
    pushRepos.push(pushRepo)
  }
  const resolved = await Promise.all(pushRepos.map((pushRepo) => getRepository(pushRepo)))
  const ids: string[] = []
  for (const item of resolved) {
    if (!item.id) {
      return null
    }
    ids.push(item.id)
  }
  return ids
}

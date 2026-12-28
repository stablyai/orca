import {
  readReviewPushRepoNames,
  type ReviewPushRepoArgs
} from '../source-control/review-push-repo-names'
import { requestAzureDevOpsJson } from './azure-devops-api-request'
import {
  parseAzureDevOpsRepoRef,
  resolveAzureDevOpsRepoRef,
  type AzureDevOpsRepoRef
} from './repository-ref'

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
    async (url) =>
      (
        await resolveAzureDevOpsRepoRef(url, {
          repoPath: args.repoPath,
          connectionId: args.connectionId,
          wslDistro: args.localGitOptions.wslDistro
        })
      )?.webBaseUrl ?? null
  )
  if (!urls) {
    return null
  }
  const ids: string[] = []
  for (const url of new Set(urls)) {
    if (url === repo.webBaseUrl.toLowerCase()) {
      continue
    }
    const pushRepo = parseAzureDevOpsRepoRef(url)
    // The token belongs to the origin's organization, which Azure serves on both dev.azure.com and
    // <organization>.visualstudio.com; a self-hosted server is one origin. Never send it elsewhere.
    const pushUrl = new URL(url)
    const sameServer = repo.organization
      ? pushUrl.protocol === 'https:' &&
        !pushUrl.port &&
        pushRepo?.organization?.toLowerCase() === repo.organization.toLowerCase()
      : pushUrl.origin === new URL(repo.webBaseUrl).origin
    const id = pushRepo && sameServer ? (await getRepository(pushRepo)).id : null
    if (!id) {
      return null
    }
    ids.push(id)
  }
  return ids
}

import { getAzureDevOpsRepoRefForRemote } from '../../azure-devops/repository-ref'
import type { HostedRemote } from '../../git/remotes/hosted-remote-url'
import type { ForgeRemoteResolver } from '../../git/remotes/self-hosted-remote'
import { configuredGiteaApiBaseUrlForHost } from '../../gitea/auth-config'
import { getGiteaRepoRefForRemote } from '../../gitea/repository-ref'
import { decodeURIComponentOrOriginal } from '#shared/text/lenient-uri-decoding'

function hostedAt(provider: HostedRemote['provider'], webUrl: string): HostedRemote {
  const { host, origin, pathname } = new URL(webUrl)
  const path = pathname.split('/').filter(Boolean).map(decodeURIComponentOrOriginal).join('/')
  return { host, path, provider, webOrigin: origin }
}

/** The repository a remote names on Azure DevOps or on the Gitea server set in Orca. */
export const resolveForgeRemote: ForgeRemoteResolver = async (repoPath, remoteName, options) => {
  const azure = await getAzureDevOpsRepoRefForRemote(repoPath, remoteName, undefined, options)
  if (azure) {
    return hostedAt('azure-devops', azure.webBaseUrl)
  }
  const gitea = await getGiteaRepoRefForRemote(repoPath, remoteName, undefined, options)
  const serverApiUrl = gitea && (await configuredGiteaApiBaseUrlForHost(gitea.apiBaseUrl))
  if (!serverApiUrl) {
    return null
  }
  // Another port on the same host can be another server, such as GitLab.
  if (gitea.explicitHttpRemote && new URL(gitea.webBaseUrl).port !== new URL(serverApiUrl).port) {
    return null
  }
  // An SSH remote names neither the web scheme and port nor the subfolder; the setting does.
  const webBaseUrl = gitea.explicitHttpRemote
    ? gitea.webBaseUrl
    : serverApiUrl.replace(/\/api\/v1$/i, '')
  const repo = [gitea.owner, gitea.repo].map(encodeURIComponent).join('/')
  return hostedAt('gitea', `${webBaseUrl}/${repo}`)
}

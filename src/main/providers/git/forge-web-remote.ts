import { getAzureDevOpsRepoRefForRemote } from '../../azure-devops/repository-ref'
import type { HostedRemote } from '../../git/remotes/hosted-remote-url'
import type { ForgeRemoteResolvers } from '../../git/remotes/self-hosted-remote'
import { configuredGiteaApiBaseUrlForHost } from '../../gitea/auth-config'
import { getGiteaRepoRefForRemote, type GiteaRepoRef } from '../../gitea/repository-ref'
import { decodeURIComponentOrOriginal } from '#shared/text/lenient-uri-decoding'

function hostedAt(provider: HostedRemote['provider'], webUrl: string): HostedRemote {
  const { host, origin, pathname } = new URL(webUrl)
  const path = pathname.split('/').filter(Boolean).map(decodeURIComponentOrOriginal).join('/')
  return { host, path, provider, webOrigin: origin }
}

/** Another port or folder on the same host can be another server, such as GitLab. */
function isOnServer(gitea: GiteaRepoRef, serverUrl: string): boolean {
  const web = new URL(`${gitea.webBaseUrl}/`)
  const server = new URL(`${serverUrl}/`)
  return gitea.explicitHttpRemote
    ? web.port === server.port && web.pathname.startsWith(server.pathname)
    : web.pathname === '/' || web.pathname === server.pathname
}

/** The repository a remote names on Azure DevOps or on the Gitea server set in Orca. */
export const forgeRemotes: ForgeRemoteResolvers = {
  azureDevOps: async (repoPath, remoteName, options) => {
    const azure = await getAzureDevOpsRepoRefForRemote(repoPath, remoteName, undefined, options)
    return azure && hostedAt('azure-devops', azure.webBaseUrl)
  },
  gitea: async (repoPath, remoteName, options) => {
    const gitea = await getGiteaRepoRefForRemote(repoPath, remoteName, undefined, options)
    const serverApiUrl = gitea && (await configuredGiteaApiBaseUrlForHost(gitea.apiBaseUrl))
    if (!serverApiUrl) {
      return null
    }
    const serverUrl = serverApiUrl.replace(/\/api\/v1$/i, '')
    if (!isOnServer(gitea, serverUrl)) {
      return null
    }
    // An SSH remote names neither the web scheme and port nor the subfolder; the setting does.
    const webBaseUrl = gitea.explicitHttpRemote ? gitea.webBaseUrl : serverUrl
    const repo = [gitea.owner, gitea.repo].map(encodeURIComponent).join('/')
    return hostedAt('gitea', `${webBaseUrl}/${repo}`)
  }
}

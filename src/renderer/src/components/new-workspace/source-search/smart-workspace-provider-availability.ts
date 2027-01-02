import { normalizeForgeWebHost } from '#shared/git/remotes/git-remote-host-alias'
import { normalizeGitRemoteUrl, splitGitRemoteKey } from '#shared/git/remotes/git-remote-identity'
import { getPublicForgeProviderForHost } from '#shared/git/remotes/public-forge-host'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

export function canUseGitLabSmartSource({
  localGitlabAvailable,
  repoBackedSourcesDisabled,
  sourceHostId
}: {
  localGitlabAvailable: boolean
  repoBackedSourcesDisabled: boolean
  sourceHostId: ExecutionHostId | null | undefined
}): boolean {
  if (repoBackedSourcesDisabled) {
    return false
  }
  const parsedHost = parseExecutionHostId(sourceHostId)
  return parsedHost?.kind === 'ssh' || parsedHost?.kind === 'runtime' || localGitlabAvailable
}

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}

/** A repo whose remote sits on a known Gitea server; remote hosts keep their own servers, so any self-hosted remote counts there. */
export function canUseGiteaSmartSource({
  remoteUrl,
  giteaServerBaseUrls,
  repoBackedSourcesDisabled,
  sourceHostId
}: {
  remoteUrl: string | null | undefined
  giteaServerBaseUrls: readonly string[]
  repoBackedSourcesDisabled: boolean
  sourceHostId: ExecutionHostId | null | undefined
}): boolean {
  const remote = remoteUrl
    ? splitGitRemoteKey(normalizeGitRemoteUrl(remoteUrl), normalizeForgeWebHost)
    : null
  // A repo needs an owner; `_git` marks a self-hosted Azure DevOps repo.
  if (
    repoBackedSourcesDisabled ||
    !remote?.tail.includes('/') ||
    /(^|\/)_git\//.test(remote.tail)
  ) {
    return false
  }
  const publicForge = getPublicForgeProviderForHost(remote.host)
  if (publicForge !== null && publicForge !== 'gitea') {
    return false
  }
  const parsedHost = parseExecutionHostId(sourceHostId)
  if (parsedHost?.kind === 'ssh' || parsedHost?.kind === 'runtime') {
    return true
  }
  return giteaServerBaseUrls.some((baseUrl) => hostnameOf(baseUrl) === remote.host)
}

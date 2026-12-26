import { parseRemoteRepo } from '@/components/right-sidebar/source-control/review/remote-repo'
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
  const remote = remoteUrl ? parseRemoteRepo(remoteUrl) : null
  if (repoBackedSourcesDisabled || !remote || remote.provider !== null) {
    return false
  }
  const parsedHost = parseExecutionHostId(sourceHostId)
  if (parsedHost?.kind === 'ssh' || parsedHost?.kind === 'runtime') {
    return true
  }
  const remoteHost = hostnameOf(remote.webBaseUrl)
  return giteaServerBaseUrls.some((baseUrl) => hostnameOf(baseUrl) === remoteHost)
}

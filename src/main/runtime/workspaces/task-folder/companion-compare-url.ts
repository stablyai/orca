import { normalizeForgeWebHost } from '../../../../shared/git/remotes/git-remote-host-alias'
import type { HostedReviewProvider } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { parseAzureDevOpsRepoRef } from '../../../azure-devops/repository-ref'
import { detectHostedReviewProvider } from '../../../source-control/forge-provider-detection'

/** The create-review page for a pushed member branch, on the forge the app detects for origin. */
export async function buildCompanionCompareUrl(
  checkoutPath: string,
  remote: string,
  remoteUrl: string,
  branch: string,
  fetchUrl: string
): Promise<string | null> {
  // Detection reads origin's fetch URL; a push elsewhere (another remote or push host) keeps the host-name guess.
  // The push already succeeded, so a failed detection only falls back to that guess.
  const provider =
    remote === 'origin' && isSameForgeService(fetchUrl, remoteUrl)
      ? await detectHostedReviewProvider({
          repoPath: checkoutPath,
          executionHostId: LOCAL_EXECUTION_HOST_ID
        }).catch(() => undefined)
      : undefined
  return buildComparePrUrl(remoteUrl, branch, provider)
}

const HTTP_REMOTE = /^(?:git\+)?https?:\/\//i

/** Two HTTP(S) remotes are one service only at one origin (scheme and port); an SSH remote's port is its transport, not the forge's. */
function isSameForgeService(fetchUrl: string, pushUrl: string): boolean {
  const fetch = parseRemoteWebAddress(fetchUrl)
  const push = parseRemoteWebAddress(pushUrl)
  if (!fetch || !push) {
    return false
  }
  if (HTTP_REMOTE.test(fetchUrl.trim()) && HTTP_REMOTE.test(pushUrl.trim())) {
    // The parsed host drops only its scheme's default port, so http and https on one name are ports 80 and 443.
    return fetch.protocol === push.protocol && fetch.host === push.host
  }
  return fetch.host.replace(/:\d+$/, '') === push.host.replace(/:\d+$/, '')
}

function normalizeRepoPath(rawPath: string): string {
  return rawPath.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '')
}

type RemoteWebAddress = { protocol: 'http:' | 'https:'; host: string; repoPath: string }

function parseRemoteWebAddress(remoteUrl: string): RemoteWebAddress | null {
  const trimmed = remoteUrl.trim().replace(/^git\+/i, '')
  let protocol: 'http:' | 'https:' = 'https:'
  let host: string | undefined
  let repoPath: string | undefined

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        protocol = parsed.protocol
        // Use parsed.host (never userinfo) so embedded HTTPS credentials never leak into browser URLs.
        host = parsed.host.toLowerCase()
      } else if (parsed.protocol === 'ssh:' || parsed.protocol === 'git:') {
        host = normalizeForgeWebHost(parsed.hostname)
      } else {
        return null
      }
      repoPath = normalizeRepoPath(parsed.pathname)
    } catch {
      return null
    }
  } else {
    // Reject `@`, `?`, `#`, `\` inside host/path so malformed SCP remotes cannot inject userinfo or queries.
    const sshMatch = /^[^@/\s]+@(\[[^\]]+\]|[^:@/?#\\\s]+):([^?#\\\s]+)$/.exec(trimmed)
    host = sshMatch?.[1] ? normalizeForgeWebHost(sshMatch[1]) : undefined
    repoPath = sshMatch?.[2] ? normalizeRepoPath(sshMatch[2]) : undefined
  }
  return host && repoPath ? { protocol, host, repoPath } : null
}

/** `provider` is the forge the app detected; without one, the host name decides. */
function buildComparePrUrl(
  remoteUrl: string,
  branch: string,
  provider?: HostedReviewProvider
): string | null {
  const trimmed = remoteUrl.trim().replace(/^git\+/i, '')
  const address = parseRemoteWebAddress(trimmed)
  if (!address) {
    return null
  }
  const { protocol, host, repoPath } = address
  const encodedBranch = encodeURIComponent(branch)
  const forge =
    provider && provider !== 'unsupported'
      ? provider
      : host.includes('gitlab')
        ? 'gitlab'
        : host.includes('bitbucket')
          ? 'bitbucket'
          : undefined
  let candidate: string
  if (forge === 'gitlab') {
    candidate = `${protocol}//${host}/${repoPath}/-/merge_requests/new?merge_request[source_branch]=${encodedBranch}`
  } else if (forge === 'bitbucket') {
    candidate = `${protocol}//${host}/${repoPath}/pull-requests/new?source=${encodedBranch}`
  } else {
    // Why: Azure has no /compare/ page and ssh.dev.azure.com serves no web pages; it follows GitLab and Bitbucket because `_git` can appear in their paths.
    const azureWebBaseUrl = parseAzureDevOpsRepoRef(trimmed)?.webBaseUrl
    candidate = azureWebBaseUrl
      ? `${azureWebBaseUrl}/pullrequestcreate?sourceRef=${encodedBranch}`
      : `${protocol}//${host}/${repoPath}/compare/${encodedBranch}?expand=1`
  }
  try {
    const validated = new URL(candidate)
    if (
      (validated.protocol !== 'https:' && validated.protocol !== 'http:') ||
      validated.username ||
      validated.password
    ) {
      return null
    }
    return validated.toString()
  } catch {
    return null
  }
}

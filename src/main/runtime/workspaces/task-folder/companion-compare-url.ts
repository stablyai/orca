import { normalizeForgeWebHost } from '#shared/git/remotes/git-remote-host-alias'
import { getPublicForgeProviderForHost } from '#shared/git/remotes/public-forge-host'
import {
  getGlabHostWebLocation,
  isCachedGlabHost,
  type LocalGitExecOptions
} from '../../../gitlab/projects/gitlab-known-host-probe'
import { parseAzureDevOpsRepoRef } from '../../../azure-devops/repository-ref'

function normalizeRepoPath(rawPath: string): string {
  return rawPath.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '')
}

type WebRemote = { protocol: 'http:' | 'https:'; host: string; repoPath: string }

function parseRemote(remoteUrl: string): WebRemote | null {
  let protocol: 'http:' | 'https:' = 'https:'
  let host: string | undefined
  let repoPath: string | undefined

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(remoteUrl)) {
    try {
      const parsed = new URL(remoteUrl)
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
    const sshMatch = /^[^@/\s]+@(\[[^\]]+\]|[^:@/?#\\\s]+):([^?#\\\s]+)$/.exec(remoteUrl)
    host = sshMatch?.[1] ? normalizeForgeWebHost(sshMatch[1]) : undefined
    repoPath = sshMatch?.[2] ? normalizeRepoPath(sshMatch[2]) : undefined
  }
  if (!host || !repoPath) {
    return null
  }
  return { protocol, host, repoPath }
}

function gitLabProjectUrl(
  remoteUrl: string,
  { protocol, host, repoPath }: WebRemote,
  gitOptions: LocalGitExecOptions
): string | null {
  // SSH clone paths start at the namespace. HTTP remotes already name the web origin and installation root.
  const { origin = `${protocol}//${host}`, subfolder: mount } =
    (/^https?:/i.test(remoteUrl)
      ? undefined
      : getGlabHostWebLocation(host, undefined, gitOptions)) ?? {}
  if (
    mount &&
    mount.split('/').some((part) => !/^[a-z0-9._~-]+$/i.test(part) || part === '.' || part === '..')
  ) {
    return null
  }
  return mount ? `${origin}/${mount}/${repoPath}` : `${origin}/${repoPath}`
}

export function buildComparePrUrl(
  remoteUrl: string,
  branch: string,
  gitOptions: LocalGitExecOptions = {}
): string | null {
  const trimmed = remoteUrl
    .trim()
    .replace(/^git\+/i, '')
    .replace(/^ssh\+git:/i, 'ssh:')
  const remote = parseRemote(trimmed)
  if (!remote) {
    return null
  }
  const { protocol, host, repoPath } = remote
  const encodedBranch = encodeURIComponent(branch)
  let candidate: string
  if (
    host.includes('gitlab') ||
    (!getPublicForgeProviderForHost(host) && isCachedGlabHost(host, gitOptions))
  ) {
    const projectUrl = gitLabProjectUrl(trimmed, remote, gitOptions)
    if (!projectUrl) {
      return null
    }
    candidate = `${projectUrl}/-/merge_requests/new?merge_request[source_branch]=${encodedBranch}`
  } else if (host.includes('bitbucket')) {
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

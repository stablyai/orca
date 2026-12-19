import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { normalizeForgeWebHost } from '../../../../../../shared/git/remotes/git-remote-host-alias'
import { isAzureDevOpsOrganizationName } from '../../../../../../shared/git/remotes/azure-devops-organization-name'

export type ManualReviewProvider = Exclude<HostedReviewProvider, 'unsupported'>

/** Prefer `http` for self-hosted web UIs when the git remote is ssh/git. Keyed by hostname. */
export type GitHostWebScheme = 'http' | 'https'
export type GitHostWebSchemes = Readonly<Record<string, GitHostWebScheme>>

export type ParseRemoteRepoOptions = {
  webSchemeByHost?: GitHostWebSchemes | null
}

export type RemoteRepoRef = {
  provider: ManualReviewProvider | null
  webBaseUrl: string
  path: string
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

function cleanPath(path: string): string | null {
  const parts = path
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
    .map(decodeSegment)
  return parts.length >= 2 ? parts.join('/') : null
}

function providerForHost(host: string): ManualReviewProvider | null {
  if (host === 'github.com') {
    return 'github'
  }
  if (host === 'gitlab.com') {
    return 'gitlab'
  }
  if (host === 'bitbucket.org') {
    return 'bitbucket'
  }
  if (
    host === 'dev.azure.com' ||
    host === 'ssh.dev.azure.com' ||
    host.endsWith('.visualstudio.com')
  ) {
    return 'azure-devops'
  }
  return null
}

function normalizeProvider(
  provider: HostedReviewProvider | null | undefined
): ManualReviewProvider | null {
  return provider && provider !== 'unsupported' ? provider : null
}

function urlPort(host: string, explicitPort?: string): number | undefined {
  if (explicitPort) {
    const port = Number(explicitPort)
    return Number.isInteger(port) && port > 0 ? port : undefined
  }
  const match = host.match(/:(\d+)$/)
  if (!match) {
    return undefined
  }
  const port = Number(match[1])
  return Number.isInteger(port) && port > 0 ? port : undefined
}

/** Resolve web UI scheme for an ssh/git remote host. Defaults to https. */
export function resolveGitHostWebScheme(
  hostname: string,
  port: number | undefined,
  schemes?: GitHostWebSchemes | null
): GitHostWebScheme {
  const bare = hostname.trim().toLowerCase()
  if (!bare) {
    return 'https'
  }
  // Why: the editor accepts port-qualified and bare keys; the remote's transport port
  // (ssh :2222) is not the web port, so the bare hostname is the canonical lookup.
  const candidates = port ? [`${bare}:${port}`, bare] : [bare]
  for (const key of candidates) {
    const scheme = schemes?.[key]
    if (scheme === 'http' || scheme === 'https') {
      return scheme
    }
  }
  return 'https'
}

export function buildWebOrigin(
  protocol: string,
  host: string,
  hostname: string,
  schemes?: GitHostWebSchemes | null
): string {
  // Why: http(s) remotes already carry the web scheme (and port); ssh/git do not.
  if (protocol === 'http:' || protocol === 'https:') {
    return `${protocol}//${host}`
  }
  return `${resolveGitHostWebScheme(hostname, urlPort(host), schemes)}://${hostname}`
}

function parseAzureDevOpsSshRemote(
  host: string,
  rawPath: string,
  schemes?: GitHostWebSchemes | null
): RemoteRepoRef | null {
  const sshHost = host.toLowerCase()
  if (sshHost !== 'ssh.dev.azure.com' && sshHost !== 'vs-ssh.visualstudio.com') {
    return null
  }
  const parts = cleanPath(rawPath)?.split('/') ?? []
  if (parts.length < 4 || parts[0].toLowerCase() !== 'v3') {
    return null
  }
  const [, organization, project, repository] = parts
  const projectPath = `${encodeURIComponent(project)}/_git/${encodeURIComponent(repository)}`
  if (sshHost === 'ssh.dev.azure.com') {
    const azureScheme = resolveGitHostWebScheme('dev.azure.com', undefined, schemes)
    return {
      provider: 'azure-devops',
      path: `${organization}/${project}/_git/${repository}`,
      webBaseUrl: `${azureScheme}://dev.azure.com/${encodePath(organization)}/${projectPath}`
    }
  }
  if (!isAzureDevOpsOrganizationName(organization)) {
    return null
  }
  const visualStudioHost = `${organization.toLowerCase()}.visualstudio.com`
  const azureScheme = resolveGitHostWebScheme(visualStudioHost, undefined, schemes)
  return {
    provider: 'azure-devops',
    path: `${project}/_git/${repository}`,
    webBaseUrl: `${azureScheme}://${visualStudioHost}/${projectPath}`
  }
}

function parseAzureDevOpsRemote(
  trimmed: string,
  schemes?: GitHostWebSchemes | null
): RemoteRepoRef | null {
  const scpLike = trimmed.match(/^(?:[^@/:]+@)?([^:\s/]+):([^\s]+?)(?:\.git)?$/)
  if (scpLike) {
    const ssh = parseAzureDevOpsSshRemote(scpLike[1], scpLike[2], schemes)
    if (ssh) {
      return ssh
    }
  }

  try {
    const url = new URL(trimmed)
    const protocol = url.protocol.toLowerCase()
    if (!['http:', 'https:', 'ssh:', 'git+ssh:'].includes(protocol)) {
      return null
    }
    const host = url.hostname.toLowerCase()
    const ssh = parseAzureDevOpsSshRemote(host, url.pathname, schemes)
    if (ssh) {
      return ssh
    }
    const parts = cleanPath(url.pathname)?.split('/') ?? []

    const gitIndex = parts.findIndex((part) => part.toLowerCase() === '_git')
    if (gitIndex < 1 || gitIndex + 1 >= parts.length) {
      return null
    }
    const project = parts[gitIndex - 1]
    const repository = parts[gitIndex + 1]
    const prefix = parts.slice(0, gitIndex - 1)
    const organization =
      host === 'dev.azure.com' ? prefix[0] : host.endsWith('.visualstudio.com') ? null : undefined
    const webPath =
      organization === undefined
        ? [...prefix, project, '_git', repository]
        : organization
          ? [organization, project, '_git', repository]
          : [...prefix, project, '_git', repository]
    return {
      provider: 'azure-devops',
      path: webPath.join('/'),
      webBaseUrl: `${buildWebOrigin(protocol, url.host, url.hostname, schemes).replace(/\/+$/, '')}/${encodePath(webPath.join('/'))}`
    }
  } catch {
    return null
  }
}

export function parseRemoteRepo(
  remoteUrl: string,
  providerHint?: HostedReviewProvider | null,
  options?: ParseRemoteRepoOptions
): RemoteRepoRef | null {
  const trimmed = remoteUrl.trim().replace(/^git\+/, '')
  if (!trimmed || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('/')) {
    return null
  }
  const schemes = options?.webSchemeByHost ?? null

  const azure = parseAzureDevOpsRemote(trimmed, schemes)
  if (azure && (providerHint == null || providerHint === 'azure-devops')) {
    return azure
  }

  const scpLike = !trimmed.includes('://')
    ? trimmed.match(/^(?:[^@/:]+@)?([^:\s/]+):([^\s]+?)(?:\.git)?$/)
    : null
  if (scpLike) {
    const host = normalizeForgeWebHost(scpLike[1])
    const path = cleanPath(scpLike[2])
    if (!path) {
      return null
    }
    const hintedProvider = normalizeProvider(providerHint)
    const scheme = resolveGitHostWebScheme(host, undefined, schemes)
    return {
      provider: hintedProvider ?? providerForHost(host) ?? null,
      path,
      webBaseUrl: `${scheme}://${host}/${encodePath(path)}`
    }
  }

  try {
    const url = new URL(trimmed)
    const protocol = url.protocol.toLowerCase()
    if (!['git:', 'http:', 'https:', 'ssh:'].includes(protocol)) {
      return null
    }
    const path = cleanPath(url.pathname)
    if (!path) {
      return null
    }
    const remoteHost = url.hostname.toLowerCase()
    const host = normalizeForgeWebHost(remoteHost)
    const hintedProvider = normalizeProvider(providerHint)
    const inferredProvider = providerForHost(host)
    const provider = hintedProvider ?? inferredProvider
    const webOrigin =
      host === remoteHost
        ? buildWebOrigin(protocol, url.host, url.hostname, schemes).replace(/\/+$/, '')
        : protocol === 'http:' || protocol === 'https:'
          ? `${protocol}//${host}`
          : `${resolveGitHostWebScheme(host, urlPort(url.host, url.port), schemes)}://${host}`
    return {
      provider,
      path,
      webBaseUrl: `${webOrigin}/${encodePath(path)}`
    }
  } catch {
    return null
  }
}

import { createRemoteRefProbeCache } from '../git/remotes/remote-ref-probe-cache'
import { isAzureDevOpsOrganizationName } from '../../shared/git/remotes/azure-devops-organization-name'
import { normalizeAzureDevOpsApiBaseUrl } from './azure-devops-api-request'

export type AzureDevOpsRepoRef = {
  host: string
  project: string
  repository: string
  apiBaseUrl: string
  webBaseUrl: string
  organization?: string | null
}

type LocalGitExecOptions = {
  wslDistro?: string
}

const repoRefProbeCache = createRemoteRefProbeCache(parseAzureDevOpsRepoRef)

/** @internal - exposed for tests only */
export function _resetAzureDevOpsRepoRefCache(): void {
  repoRefProbeCache.clear()
}

/** @internal - exposed for tests only */
export function _getAzureDevOpsRepoRefCacheSize(): number {
  return repoRefProbeCache.size()
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function encodeSegment(value: string): string {
  return encodeURIComponent(value)
}

function splitPath(path: string): string[] {
  return path
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
    .map(decodeSegment)
}

function joinUrl(origin: string, segments: readonly string[]): string {
  const path = segments.map(encodeSegment).join('/')
  return path ? `${origin.replace(/\/+$/, '')}/${path}` : origin.replace(/\/+$/, '')
}

function parseGitHttpPath(
  parts: readonly string[]
): { prefix: string[]; project: string; repository: string } | null {
  const gitIndex = parts.findIndex((part) => part.toLowerCase() === '_git')
  if (gitIndex < 1 || gitIndex + 1 >= parts.length) {
    return null
  }
  const project = parts[gitIndex - 1]
  const repository = parts[gitIndex + 1]
  if (!project || !repository) {
    return null
  }
  return {
    prefix: parts.slice(0, gitIndex - 1),
    project,
    repository
  }
}

// Azure's cloud clone URLs omit the project when the repository has the same name.
function restoreOmittedProject(parts: string[], projectIndex: number): string[] {
  const repository = parts[projectIndex + 1]
  return repository && parts[projectIndex].toLowerCase() === '_git'
    ? parts.toSpliced(projectIndex, 0, repository)
    : parts
}

function makeCloudRef(
  host: string,
  organization: string,
  project: string,
  repository: string
): AzureDevOpsRepoRef {
  return {
    host: host.toLowerCase(),
    organization,
    project,
    repository,
    apiBaseUrl: joinUrl('https://dev.azure.com', [organization, project]),
    webBaseUrl: joinUrl('https://dev.azure.com', [organization, project, '_git', repository])
  }
}

function makeServerRef(
  host: string,
  origin: string,
  prefix: readonly string[],
  project: string,
  repository: string
): AzureDevOpsRepoRef {
  return {
    host: host.toLowerCase(),
    organization: null,
    project,
    repository,
    apiBaseUrl: joinUrl(origin, [...prefix, project]),
    webBaseUrl: joinUrl(origin, [...prefix, project, '_git', repository])
  }
}

function parseDevAzureUrl(url: URL): AzureDevOpsRepoRef | null {
  const parsed = parseGitHttpPath(restoreOmittedProject(splitPath(url.pathname), 1))
  const organization = parsed?.prefix[0]
  if (!parsed || !organization) {
    return null
  }
  return makeCloudRef(url.hostname, organization, parsed.project, parsed.repository)
}

function parseVisualStudioUrl(url: URL): AzureDevOpsRepoRef | null {
  const parts = splitPath(url.pathname)
  const projectIndex = parts[0]?.toLowerCase() === 'defaultcollection' ? 1 : 0
  const parsed = parseGitHttpPath(restoreOmittedProject(parts, projectIndex))
  const suffix = '.visualstudio.com'
  const host = url.hostname.toLowerCase()
  if (!parsed || !host.endsWith(suffix)) {
    return null
  }
  const organization = host.slice(0, -suffix.length)
  if (!organization) {
    return null
  }
  return {
    host,
    organization,
    project: parsed.project,
    repository: parsed.repository,
    apiBaseUrl: joinUrl(url.origin, [...parsed.prefix, parsed.project]),
    webBaseUrl: joinUrl(url.origin, [...parsed.prefix, parsed.project, '_git', parsed.repository])
  }
}

function parseCloudSshPath(host: string, rawPath: string): AzureDevOpsRepoRef | null {
  const sshHost = host.toLowerCase()
  if (!isCloudSshHost(sshHost)) {
    return null
  }
  const parts = splitPath(rawPath)
  if (parts.length < 4 || parts[0].toLowerCase() !== 'v3') {
    return null
  }
  const [, organization, project, repository] = parts
  if (!organization || !project || !repository) {
    return null
  }
  if (sshHost === 'ssh.dev.azure.com') {
    return makeCloudRef('dev.azure.com', organization, project, repository)
  }
  // Older orgs' SSH host; match what their https://<org>.visualstudio.com remotes resolve to.
  if (!isAzureDevOpsOrganizationName(organization)) {
    return null
  }
  const webHost = `${organization.toLowerCase()}.visualstudio.com`
  const origin = `https://${webHost}`
  return {
    host: webHost,
    organization,
    project,
    repository,
    apiBaseUrl: joinUrl(origin, [project]),
    webBaseUrl: joinUrl(origin, [project, '_git', repository])
  }
}

function isCloudSshHost(host: string): boolean {
  return host === 'ssh.dev.azure.com' || host === 'vs-ssh.visualstudio.com'
}

function parseScpLike(remoteUrl: string): AzureDevOpsRepoRef | null {
  const match = remoteUrl.match(/^(?:[^@/:]+@)?([^:\s/]+):([^\s]+?)(?:\.git)?$/)
  if (!match) {
    return null
  }
  return parseCloudSshPath(match[1], match[2])
}

export function parseAzureDevOpsRepoRef(remoteUrl: string): AzureDevOpsRepoRef | null {
  const trimmed = remoteUrl.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    return parseScpLike(trimmed)
  }

  try {
    const url = new URL(trimmed)
    const host = url.hostname.toLowerCase()
    if (isCloudSshHost(host)) {
      return parseCloudSshPath(host, url.pathname)
    }
    if (!['http:', 'https:', 'ssh:', 'git+ssh:'].includes(url.protocol.toLowerCase())) {
      return null
    }
    if (host === 'dev.azure.com') {
      return parseDevAzureUrl(url)
    }
    if (host.endsWith('.visualstudio.com')) {
      return parseVisualStudioUrl(url)
    }

    const parsed = parseGitHttpPath(splitPath(url.pathname))
    if (!parsed) {
      return null
    }
    if (url.protocol === 'ssh:' || url.protocol === 'git+ssh:') {
      // The SSH host and port are not an API endpoint. Only use the configured collection.
      const configured = process.env.ORCA_AZURE_DEVOPS_API_BASE_URL?.trim()
      if (!configured || !host || !parsed.prefix.length) {
        return null
      }
      const base = new URL(normalizeAzureDevOpsApiBaseUrl(configured))
      if (base.protocol !== 'https:' && base.protocol !== 'http:') {
        return null
      }
      const { prefix, project, repository } = parsed
      const collection = joinUrl(base.origin, prefix)
      const projectUrl = joinUrl(collection, [project])
      if (base.href !== collection && base.href !== projectUrl) {
        return null
      }
      return {
        ...makeServerRef(host, `https://${host}`, prefix, project, repository),
        apiBaseUrl: projectUrl
      }
    }
    // Self-hosted Azure remotes are identified by the _git path, not the hostname.
    return makeServerRef(host, url.origin, parsed.prefix, parsed.project, parsed.repository)
  } catch {
    return null
  }
}

export async function getAzureDevOpsRepoRefForRemote(
  repoPath: string,
  remoteName: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<AzureDevOpsRepoRef | null> {
  return repoRefProbeCache.get(repoPath, remoteName, connectionId, localGitOptions)
}

export async function getAzureDevOpsRepoRef(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<AzureDevOpsRepoRef | null> {
  return getAzureDevOpsRepoRefForRemote(repoPath, 'origin', connectionId, localGitOptions)
}

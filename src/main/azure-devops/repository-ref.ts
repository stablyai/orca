import { isAzureDevOpsOrganizationName } from '#shared/git/remotes/azure-devops-organization-name'
import { isLocalFilesystemRemote, parseScpRemoteUrl } from '#shared/git/remotes/git-remote-identity'
import { getPublicForgeProviderForHost } from '#shared/git/remotes/public-forge-host'
import { decodeURIComponentOrOriginal } from '#shared/text/lenient-uri-decoding'
import { localGitRuntimeDistro } from '../git/command-runner/host-routing/local-git-runtime-router'
import {
  createRemoteRefProbeCache,
  type RemoteRefLocalGitOptions
} from '../git/remotes/remote-ref-probe-cache'
import {
  resolveSshConfigHostname,
  type SshConfigResolutionContext
} from '../github/repositories/github-ssh-host-alias-resolution'
import { normalizeAzureDevOpsApiBaseUrl } from './azure-devops-api-request'

export type AzureDevOpsRepoRef = {
  host: string
  project: string
  repository: string
  apiBaseUrl: string
  webBaseUrl: string
  organization?: string | null
}

type AzureDevOpsCloudSshPath = {
  organization: string
  project: string
  repository: string
}

type AzureDevOpsRemote =
  | { ref: AzureDevOpsRepoRef; sshHost: null }
  | { ref: null; cloudSshPath: AzureDevOpsCloudSshPath; sshHost: string }

const repoRefProbeCache = createRemoteRefProbeCache(parseAzureDevOpsRemote)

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
    .map(decodeURIComponentOrOriginal)
}

function joinUrl(origin: string, segments: readonly string[]): string {
  const path = segments.map(encodeSegment).join('/')
  return path ? `${origin.replace(/\/+$/, '')}/${path}` : origin.replace(/\/+$/, '')
}

// Azure DevOps limited-refs clone URLs insert /_full/<repo> or /_optimized/<repo>.
function repositoryAt(parts: readonly string[], index: number): string | undefined {
  const segment = parts[index]
  if (segment && /^_(?:full|optimized)$/i.test(segment) && parts.length > index + 1) {
    return parts.length === index + 2 ? parts[index + 1] : undefined
  }
  return segment
}

function parseGitHttpPath(
  parts: readonly string[]
): { prefix: string[]; project: string; repository: string } | null {
  const gitIndex = parts.findIndex((part) => part.toLowerCase() === '_git')
  if (gitIndex < 1 || gitIndex + 1 >= parts.length) {
    return null
  }
  const project = parts[gitIndex - 1]
  const repository = repositoryAt(parts, gitIndex + 1)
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
  if (parts[projectIndex]?.toLowerCase() !== '_git') {
    return parts
  }
  const repository = repositoryAt(parts, projectIndex + 1)
  return repository ? parts.toSpliced(projectIndex, 0, repository) : parts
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
  const protocol = url.protocol.toLowerCase()
  const origin = protocol === 'http:' || protocol === 'https:' ? url.origin : `https://${host}`
  return {
    host,
    organization,
    project: parsed.project,
    repository: parsed.repository,
    apiBaseUrl: joinUrl(origin, [...parsed.prefix, parsed.project]),
    webBaseUrl: joinUrl(origin, [...parsed.prefix, parsed.project, '_git', parsed.repository])
  }
}

function isCloudSshHost(host: string): boolean {
  return host === 'ssh.dev.azure.com' || host === 'vs-ssh.visualstudio.com'
}

function parseCloudSshPathParts(rawPath: string): AzureDevOpsCloudSshPath | null {
  const parts = splitPath(rawPath)
  if (parts.length < 4 || parts[0].toLowerCase() !== 'v3') {
    return null
  }
  const [, organization, project] = parts
  const repository = repositoryAt(parts, 3)
  if (!organization || !project || !repository) {
    return null
  }
  return { organization, project, repository }
}

function makeCloudSshRef(
  host: string,
  { organization, project, repository }: AzureDevOpsCloudSshPath
): AzureDevOpsRepoRef | null {
  const sshHost = host.trim().toLowerCase()
  if (sshHost === 'ssh.dev.azure.com') {
    return makeCloudRef('dev.azure.com', organization, project, repository)
  }
  if (sshHost !== 'vs-ssh.visualstudio.com') {
    return null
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

function cloudSshRemote(rawHost: string, rawPath: string): AzureDevOpsRemote | null {
  if (!rawHost) {
    return null
  }
  const cloudSshPath = parseCloudSshPathParts(rawPath)
  if (!cloudSshPath) {
    return null
  }
  const direct = makeCloudSshRef(rawHost, cloudSshPath)
  if (direct) {
    return { ref: direct, sshHost: null }
  }
  const owner = getPublicForgeProviderForHost(rawHost)
  if (isCloudSshHost(rawHost.toLowerCase()) || (owner && owner !== 'azure-devops')) {
    return null
  }
  return { ref: null, cloudSshPath, sshHost: rawHost }
}

function parseServerSshRef(host: string, pathname: string): AzureDevOpsRepoRef | null {
  const parsed = parseGitHttpPath(splitPath(pathname))
  // The SSH host and port serve neither the API nor web pages; only the configured collection does.
  const configured = process.env.ORCA_AZURE_DEVOPS_API_BASE_URL?.trim()
  if (!parsed || !configured || !host || !parsed.prefix.length) {
    return null
  }
  let base: URL
  try {
    base = new URL(normalizeAzureDevOpsApiBaseUrl(configured))
  } catch {
    return null
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') {
    return null
  }
  const { prefix, project, repository } = parsed
  const ref = makeServerRef(host, base.origin, prefix, project, repository)
  return base.href === joinUrl(base.origin, prefix) || base.href === ref.apiBaseUrl ? ref : null
}

function parseAzureDevOpsRemote(remoteUrl: string): AzureDevOpsRemote | null {
  const trimmed = remoteUrl.trim()
  if (!trimmed || trimmed.includes('\0') || isLocalFilesystemRemote(trimmed)) {
    return null
  }
  // Azure DevOps project and repository names can contain spaces.
  const scp = parseScpRemoteUrl(trimmed, { allowSpacesInPath: true })
  if (scp && !/[?#\\\r\n\t\v\f]/.test(scp.path)) {
    return cloudSshRemote(scp.host, scp.path)
  }

  try {
    const url = new URL(trimmed)
    const protocol = url.protocol.toLowerCase()
    const ssh = protocol === 'ssh:' || protocol === 'git+ssh:' || protocol === 'ssh+git:'
    if (!ssh && protocol !== 'http:' && protocol !== 'https:') {
      return null
    }
    const host = url.hostname.toLowerCase()
    if (ssh && isCloudSshHost(host)) {
      return cloudSshRemote(url.hostname, url.pathname)
    }
    if (host === 'dev.azure.com') {
      const ref = parseDevAzureUrl(url)
      return ref && { ref, sshHost: null }
    }
    if (host.endsWith('.visualstudio.com')) {
      const ref = parseVisualStudioUrl(url)
      return ref && { ref, sshHost: null }
    }
    if (ssh) {
      // Check configured self-hosted collections first so a collection named `v3` is not treated as a cloud alias.
      const serverRef = parseServerSshRef(host, url.pathname)
      return serverRef
        ? { ref: serverRef, sshHost: null }
        : cloudSshRemote(url.hostname, url.pathname)
    }

    const parsed = parseGitHttpPath(splitPath(url.pathname))
    if (!parsed) {
      return null
    }
    // Self-hosted Azure remotes are identified by the _git path, not the hostname.
    return {
      ref: makeServerRef(host, url.origin, parsed.prefix, parsed.project, parsed.repository),
      sshHost: null
    }
  } catch {
    return null
  }
}

export function parseAzureDevOpsRepoRef(remoteUrl: string): AzureDevOpsRepoRef | null {
  const remote = parseAzureDevOpsRemote(remoteUrl)
  return remote && !remote.sshHost ? remote.ref : null
}

async function resolveRemote(
  remote: AzureDevOpsRemote | null,
  context: SshConfigResolutionContext
): Promise<AzureDevOpsRepoRef | null> {
  if (!remote) {
    return null
  }
  if (!remote.sshHost) {
    return remote.ref
  }
  const { hostname } = await resolveSshConfigHostname(remote.sshHost, context)
  return hostname ? makeCloudSshRef(hostname, remote.cloudSshPath) : null
}

export function resolveAzureDevOpsRepoRef(
  remoteUrl: string,
  context: SshConfigResolutionContext
): Promise<AzureDevOpsRepoRef | null> {
  return resolveRemote(parseAzureDevOpsRemote(remoteUrl), {
    ...context,
    wslDistro: context.wslDistro ?? localGitRuntimeDistro(context.repoPath)
  })
}

export async function getAzureDevOpsRepoRefForRemote(
  repoPath: string,
  remoteName: string,
  connectionId?: string | null,
  localGitOptions: RemoteRefLocalGitOptions = {}
): Promise<AzureDevOpsRepoRef | null> {
  const wslDistro = localGitOptions.wslDistro ?? localGitRuntimeDistro(repoPath)
  const remote = await repoRefProbeCache.get(repoPath, remoteName, connectionId, {
    ...localGitOptions,
    wslDistro
  })
  return resolveRemote(remote, { repoPath, connectionId, wslDistro })
}

export async function getAzureDevOpsRepoRef(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: RemoteRefLocalGitOptions = {}
): Promise<AzureDevOpsRepoRef | null> {
  return getAzureDevOpsRepoRefForRemote(repoPath, 'origin', connectionId, localGitOptions)
}

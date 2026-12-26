import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import type { GitAdmissionTier } from '../../../shared/rpc-contract/source-control/git-admission-tier-params'
import { addWslEnvKeys } from '../../../shared/shell/wsl/wsl-env'
import { isTransientGitProbeError, readRemoteUrl } from '../../git/remotes/remote-url-probe'
import { UNSIGNED_REMOTE_NAME_LISTING_TTL_MS } from '../../git/remotes/remote-name-listing'
import { NEGATIVE_ENTRY_TTL_MS } from '../../git/remotes/remote-ref-probe-cache'
import { readLocalGitConfigSignature } from '../../github/repositories/local-git-config-signature'
import { resolveSshProject } from './glab-ssh-project-ref'
import { runProjectRefProbeOnce } from './project-ref-inflight'
import {
  getGlabHostsForSshHost,
  getGlabHostWebLocation,
  getGlabPartialHosts,
  isGlabHostKnownUnauthenticated,
  knownHostsExecutionKey,
  parseGlabAuthStatusHosts,
  rememberGlabHostUnauthenticated,
  rememberGlabHostWebLocations,
  rememberGlabKnownHosts,
  type LocalGitExecOptions
} from './gitlab-known-host-probe'
import {
  DEFAULT_GITLAB_HOSTS,
  normalizeGitLabHost,
  parseGitLabProjectRef,
  parseGitLabProjectRefCandidate,
  stripGitLabSubfolder,
  type ProjectRef
} from './project-ref-parser'

const PROJECT_REF_CACHE_MAX_ENTRIES = 512

type CachedProjectRef = { value: ProjectRef | null; expiresAt: number; configSignature?: string }

const projectRefCache = new Map<string, CachedProjectRef>()

function rememberProjectRefCacheEntry(
  cacheKey: string,
  value: ProjectRef | null,
  configSignature?: string
): void {
  // Git config signatures omit global Git, SSH and auth configuration, so signed hits also expire.
  projectRefCache.set(cacheKey, {
    value,
    expiresAt:
      Date.now() +
      (configSignature === undefined ? UNSIGNED_REMOTE_NAME_LISTING_TTL_MS : NEGATIVE_ENTRY_TTL_MS),
    ...(configSignature !== undefined ? { configSignature } : {})
  })
  while (projectRefCache.size > PROJECT_REF_CACHE_MAX_ENTRIES) {
    const oldestKey = projectRefCache.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    projectRefCache.delete(oldestKey)
  }
}

export async function getProjectRefForRemote(
  repoPath: string,
  remoteName: string,
  knownHosts: readonly string[] = DEFAULT_GITLAB_HOSTS,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ProjectRef | null> {
  return getProjectRefForRemoteWithSignature(
    readLocalGitConfigSignature({ repoPath, connectionId, ...localGitOptions }),
    repoPath,
    remoteName,
    knownHosts,
    connectionId,
    localGitOptions
  )
}

export async function getProjectRefForRemoteWithSignature(
  initialSignature: Promise<string | undefined>,
  repoPath: string,
  remoteName: string,
  knownHosts: readonly string[] = DEFAULT_GITLAB_HOSTS,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ProjectRef | null> {
  // Authenticated host inventory participates in cache identity so new logins invalidate old misses.
  const runtimeKey = connectionId ?? `local:${localGitOptions.wslDistro ?? 'host'}`
  const cacheKey = `${runtimeKey}\0${repoPath}\0${remoteName}\0${knownHosts.join(',')}`
  const configSignature = await initialSignature
  const cached = projectRefCache.get(cacheKey)
  if (cached) {
    if (
      cached.expiresAt > Date.now() &&
      (configSignature !== undefined || (!connectionId && !localGitOptions.wslDistro)) &&
      cached.configSignature === configSignature
    ) {
      return cached.value
    }
    projectRefCache.delete(cacheKey)
  }

  return runProjectRefProbeOnce(`${cacheKey}\0${configSignature ?? ''}`, (ownsKey) =>
    resolveProjectRefForRemote(
      repoPath,
      remoteName,
      knownHosts,
      connectionId,
      cacheKey,
      ownsKey,
      localGitOptions,
      configSignature
    )
  )
}

async function resolveProjectRefForRemote(
  repoPath: string,
  remoteName: string,
  knownHosts: readonly string[],
  connectionId: string | null | undefined,
  cacheKey: string,
  ownsKey: () => boolean,
  localGitOptions: LocalGitExecOptions,
  configSignature: string | undefined
): Promise<ProjectRef | null> {
  // Abandoned probes may answer their callers but must not overwrite newer cached identity.
  const publish = (value: ProjectRef | null): void => {
    if (ownsKey()) {
      rememberProjectRefCacheEntry(cacheKey, value, configSignature)
    }
  }
  try {
    const stdout = await readRemoteUrl(
      {
        repoPath,
        connectionId,
        ...(localGitOptions.wslDistro ? { wslDistro: localGitOptions.wslDistro } : {}),
        ...(localGitOptions.admissionTier ? { admissionTier: localGitOptions.admissionTier } : {})
      },
      remoteName,
      configSignature
    )
    if (stdout === null) {
      return null
    }
    const publishProject = (project: ProjectRef): ProjectRef => {
      const resolved = resolveGitLabRemoteProjectPath(
        project,
        stdout,
        connectionId,
        localGitOptions
      )
      publish(resolved)
      return resolved
    }
    const result = parseGitLabProjectRef(stdout, knownHosts)
    if (result) {
      return publishProject(result)
    }
    const remoteCandidate = parseGitLabProjectRefCandidate(stdout)
    const mappedHosts =
      remoteCandidate && !/^(?:https?|git):\/\//i.test(stdout.trim())
        ? getGlabHostsForSshHost(remoteCandidate.host, connectionId, localGitOptions)
        : []
    if (remoteCandidate && mappedHosts.length > 0) {
      const { project, settled } = await resolveSshProject(
        remoteCandidate,
        mappedHosts,
        knownHostsExecutionKey(connectionId, localGitOptions),
        (host) => glabProjectExecOptions(repoPath, { host }, connectionId, localGitOptions)
      )
      if (project && settled) {
        publish(project)
      }
      if (project || !settled) {
        return project
      }
    }
    if (
      remoteCandidate &&
      (await isGlabConfiguredForRemoteHost(
        repoPath,
        remoteCandidate,
        connectionId,
        localGitOptions
      ))
    ) {
      rememberGlabKnownHosts([remoteCandidate.host], connectionId, localGitOptions)
      return publishProject(remoteCandidate)
    }
    const partial = parseGitLabProjectRef(
      stdout,
      getGlabPartialHosts(connectionId, localGitOptions)
    )
    if (partial) {
      // Evidence from an unsettled discovery uses the same finite expiry and never remembers auth.
      return publishProject(partial)
    }
  } catch (error) {
    // Failed SSH and transient probes do not establish a stable non-GitLab remote.
    if (connectionId || isTransientGitProbeError(error)) {
      return null
    }
  }
  publish(null)
  return null
}

/** HTTP clone URLs include the instance's relative URL root; the API project path starts after it. */
export function resolveGitLabRemoteProjectPath(
  project: ProjectRef,
  remoteUrl: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): ProjectRef {
  // SSH paths already start at the namespace.
  if (!/^https?:\/\//i.test(remoteUrl.trim())) {
    return project
  }
  const subfolder = getGlabHostWebLocation(project.host, connectionId, localGitOptions)?.subfolder
  return subfolder ? stripGitLabSubfolder(project, subfolder) : project
}

export async function getProjectRef(
  repoPath: string,
  knownHosts?: readonly string[],
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ProjectRef | null> {
  return getProjectRefForRemote(repoPath, 'origin', knownHosts, connectionId, localGitOptions)
}

export function glabRepoExecOptions(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): { cwd?: string; wslDistro?: string; admissionTier?: GitAdmissionTier } {
  return connectionId
    ? {}
    : {
        cwd: repoPath,
        ...(localGitOptions.wslDistro ? { wslDistro: localGitOptions.wslDistro } : {}),
        ...(localGitOptions.admissionTier ? { admissionTier: localGitOptions.admissionTier } : {})
      }
}

export function glabHostnameArgs(
  projectRef: Pick<ProjectRef, 'host'> | null | undefined,
  connectionId?: string | null
): string[] {
  return connectionId && projectRef?.host ? ['--hostname', projectRef.host] : []
}

/** mr/issue reject --hostname, and older glab resolves a bare -R against its default host, not the cwd remote; use GITLAB_HOST. */
export function glabHostEnvOptions(projectRef: Pick<ProjectRef, 'host'> | null | undefined): {
  env?: NodeJS.ProcessEnv
} {
  if (!projectRef?.host) {
    return {}
  }
  const env: NodeJS.ProcessEnv = { ...process.env, GITLAB_HOST: projectRef.host }
  if (process.platform === 'win32') {
    // Environment values cross wsl.exe only when named in WSLENV.
    addWslEnvKeys(env, ['GITLAB_HOST'])
  }
  return { env }
}

/** Pins only ssh_host mappings, where cwd inference can pick another host; pinning a web port that is no glab host key drops the login. */
export function glabProjectExecOptions(
  repoPath: string,
  projectRef: Pick<ProjectRef, 'host'> | null | undefined,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): ReturnType<typeof glabRepoExecOptions> & { env?: NodeJS.ProcessEnv } {
  return {
    ...glabRepoExecOptions(repoPath, connectionId, localGitOptions),
    ...(projectRef &&
    getGlabHostWebLocation(projectRef.host, connectionId, localGitOptions)?.sshHost
      ? glabHostEnvOptions(projectRef)
      : {})
  }
}

async function isGlabConfiguredForRemoteHost(
  repoPath: string,
  projectRef: Pick<ProjectRef, 'host'>,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<boolean> {
  // Share negative auth results per host across all repository identity misses.
  if (isGlabHostKnownUnauthenticated(projectRef.host, connectionId, localGitOptions)) {
    return false
  }
  try {
    const result = await glabExecFileAsync(
      ['auth', 'status', '--hostname', projectRef.host],
      glabRepoExecOptions(repoPath, connectionId, localGitOptions)
    )
    if (result === undefined) {
      rememberGlabHostUnauthenticated(projectRef.host, connectionId, localGitOptions)
      return false
    }
    rememberGlabHostWebLocations(
      `${result.stdout}\n${result.stderr}`,
      connectionId,
      localGitOptions
    )
    return true
  } catch (error) {
    const execLike = error as { stdout?: unknown; stderr?: unknown; message?: unknown }
    const output =
      [execLike.stdout, execLike.stderr, execLike.message]
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        .join('\n') || String(error)
    const hosts = parseGlabAuthStatusHosts(output).map(normalizeGitLabHost)
    if (hosts.includes(normalizeGitLabHost(projectRef.host))) {
      rememberGlabHostWebLocations(output, connectionId, localGitOptions)
      return true
    }
    rememberGlabHostUnauthenticated(projectRef.host, connectionId, localGitOptions)
    return false
  }
}

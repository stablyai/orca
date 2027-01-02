import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'
import { addWslEnvKeys } from '#shared/shell/wsl/wsl-env'
import { isTransientGitProbeError, readRemoteUrl } from '../../git/remotes/remote-url-probe'
import {
  resolveSshRemoteEndpoint,
  type SshRemoteEndpoint
} from '../../git/remotes/ssh-alias-remote'
import { readLocalGitConfigSignature } from '../../github/repositories/local-git-config-signature'
import {
  hasStoredGlabLogin,
  isGlabConfiguredForRemoteHost,
  learnOmittedGlabHosts
} from './glab-remote-host-login'
import { resolveGitLabRemoteProjectPath } from './glab-remote-web-origin'
import { resolveSshProject } from './glab-ssh-project-ref'
import {
  isAuthorizedGlabProject,
  isGitLabSshAlias,
  isPinnedGlabHost,
  rememberGitLabSshAlias,
  rememberSshAliasedGlabHost
} from './ssh-aliased-glab-hosts'
import { projectRefCache, rememberProjectRefCacheEntry } from './project-ref-cache'
import { runProjectRefProbeOnce } from './project-ref-inflight'
import {
  getGlabConfiguredHosts,
  getGlabHostsForSshHost,
  getGlabHostWebLocation,
  getGlabHostWebLocations,
  getGlabPartialHosts,
  glabRunKey,
  knownHostsExecutionKey,
  rememberGlabKnownHosts,
  type LocalGitExecOptions
} from './gitlab-known-host-probe'
import {
  DEFAULT_GITLAB_HOSTS,
  parseGitLabProjectRef,
  parseGitLabProjectRefCandidate,
  type ProjectRef,
  type ProjectRefResolution
} from './project-ref-parser'

export async function getProjectRefForRemote(
  repoPath: string,
  remoteName: string,
  knownHosts: readonly string[] = DEFAULT_GITLAB_HOSTS,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ProjectRef | null> {
  const { project } = await getProjectResolutionForRemote(
    repoPath,
    remoteName,
    knownHosts,
    connectionId,
    localGitOptions
  )
  return project
}

/** Callers that try several remotes must stop at an unsettled one, or they act on another project. */
export async function getProjectResolutionForRemote(
  repoPath: string,
  remoteName: string,
  knownHosts: readonly string[] = DEFAULT_GITLAB_HOSTS,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ProjectRefResolution> {
  return getProjectResolutionForRemoteWithSignature(
    readLocalGitConfigSignature({ repoPath, connectionId, ...localGitOptions }),
    repoPath,
    remoteName,
    knownHosts,
    connectionId,
    localGitOptions
  )
}

export async function getProjectResolutionForRemoteWithSignature(
  initialSignature: Promise<string | undefined>,
  repoPath: string,
  remoteName: string,
  knownHosts: readonly string[] = DEFAULT_GITLAB_HOSTS,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<ProjectRefResolution> {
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
      return { project: cached.value, settled: true }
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
): Promise<ProjectRefResolution> {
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
      return { project: null, settled: true }
    }
    const publishProject = (project: ProjectRef): ProjectRefResolution => {
      const resolved = resolveGitLabRemoteProjectPath(
        project,
        stdout,
        repoPath,
        connectionId,
        localGitOptions
      )
      publish(resolved)
      return { project: resolved, settled: true }
    }
    const execOptions = glabRepoExecOptions(repoPath, connectionId, localGitOptions)
    const executionKey = knownHostsExecutionKey(connectionId, localGitOptions)
    const isHttpOrGitUrl = /^(?:https?|git):\/\//i.test(stdout.trim())
    const resolveCandidate = async (
      ssh?: SshRemoteEndpoint
    ): Promise<ProjectRefResolution | null> => {
      const sshHostname = ssh?.hostname ?? undefined
      const candidate = parseGitLabProjectRefCandidate(stdout, sshHostname)
      if (!candidate) {
        return null
      }
      // Another forge can share the hostname on its own SSH port.
      const customPort = ssh?.port === 22 || candidate.host === 'gitlab.com' ? undefined : ssh?.port
      const confirmProject = async (
        apiHosts: readonly string[]
      ): Promise<ProjectRefResolution | null> => {
        const { project, settled } = await resolveSshProject(
          candidate,
          apiHosts,
          executionKey,
          (host) => ({ ...execOptions, ...glabHostEnvOptions({ host }) }),
          customPort
        )
        if (!settled && ssh && customPort && !isGitLabSshAlias(executionKey, ssh.alias)) {
          return { project: null, settled: true }
        }
        if (project && settled) {
          publish(project)
        }
        return project || !settled ? { project, settled } : null
      }
      const acceptProject = async (project: ProjectRef): Promise<ProjectRefResolution | null> =>
        customPort ? confirmProject([project.host]) : publishProject(project)
      const known = parseGitLabProjectRef(stdout, knownHosts, sshHostname)
      if (known) {
        // gitlab.com is always known; when glab defaults to another host, reads must name it too.
        if (!connectionId && getGlabConfiguredHosts(connectionId, localGitOptions).length > 0) {
          await hasStoredGlabLogin(known.host, repoPath, connectionId, localGitOptions)
        }
        return acceptProject(known)
      }
      // Like glab, a host with its own login wins over another host's ssh_host; `auth status` may omit it.
      if (
        await isGlabConfiguredForRemoteHost(execOptions, candidate, connectionId, localGitOptions)
      ) {
        // Ported hosts passed a stored-login check, which holds only where this repository's glab runs.
        if (!/:\d+$/.test(candidate.host)) {
          rememberGlabKnownHosts([candidate.host], connectionId, localGitOptions)
        }
        return acceptProject(candidate)
      }
      const mappedHosts = isHttpOrGitUrl
        ? []
        : getGlabHostsForSshHost(candidate.host, connectionId, localGitOptions)
      const mapped = mappedHosts.length > 0 ? await confirmProject(mappedHosts) : null
      if (mapped) {
        return mapped
      }
      const partial = parseGitLabProjectRef(
        stdout,
        getGlabPartialHosts(connectionId, localGitOptions),
        sshHostname
      )
      // Evidence from an unsettled discovery uses the same finite expiry and never remembers auth.
      return partial ? acceptProject(partial) : null
    }
    let sshHostname: string | undefined
    const resolveAsWrittenOrAliased = async (): Promise<ProjectRefResolution | null> => {
      const asWritten = await resolveCandidate()
      if (asWritten || connectionId || !parseGitLabProjectRefCandidate(stdout)) {
        return asWritten
      }
      const ssh = await resolveSshRemoteEndpoint(repoPath, stdout, localGitOptions)
      if (ssh && !ssh.hostname) {
        return { project: null, settled: !isGitLabSshAlias(executionKey, ssh.alias) }
      }
      sshHostname = ssh?.hostname ?? undefined
      const aliased = ssh ? await resolveCandidate(ssh) : null
      if (ssh && aliased?.project) {
        rememberSshAliasedGlabHost(aliased.project.host)
        rememberGitLabSshAlias(executionKey, ssh.alias)
      }
      return aliased
    }
    const locationsBefore = getGlabHostWebLocations(connectionId, localGitOptions)
    const resolved = await resolveAsWrittenOrAliased()
    if (resolved) {
      return resolved
    }
    // An alias of another public forge has no GitLab login to learn.
    if (!isHttpOrGitUrl && parseGitLabProjectRefCandidate(stdout, sshHostname)) {
      await learnOmittedGlabHosts(repoPath, connectionId, localGitOptions)
      // Another remote's lookup may have learned them meanwhile.
      if (getGlabHostWebLocations(connectionId, localGitOptions) !== locationsBefore) {
        const relearned = await resolveAsWrittenOrAliased()
        if (relearned) {
          return relearned
        }
      }
    }
  } catch (error) {
    // Failed SSH and transient probes do not establish a stable non-GitLab remote.
    if (connectionId || isTransientGitProbeError(error)) {
      return { project: null, settled: true }
    }
  }
  publish(null)
  return { project: null, settled: true }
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
  repoPath: string | undefined,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions
): string[] {
  return projectRef?.host &&
    (connectionId ||
      isPinnedGlabHost(projectRef, glabRunKey(repoPath, connectionId, localGitOptions)))
    ? ['--hostname', projectRef.host]
    : []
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

/** Pin authorized overrides and ssh_host mappings. An inferred web port may not be a glab login key. */
export function glabProjectExecOptions(
  repoPath: string,
  projectRef: Pick<ProjectRef, 'host'> | null | undefined,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): ReturnType<typeof glabRepoExecOptions> & { env?: NodeJS.ProcessEnv } {
  return {
    ...glabRepoExecOptions(repoPath, connectionId, localGitOptions),
    ...(projectRef &&
    (isAuthorizedGlabProject(projectRef, glabRunKey(repoPath, connectionId, localGitOptions)) ||
      getGlabHostWebLocation(projectRef.host, connectionId, localGitOptions)?.sshHost)
      ? glabHostEnvOptions(projectRef)
      : {})
  }
}

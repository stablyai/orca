import {
  glabExecFileAsync,
  type GlabExecOptions
} from '../../git/command-runner/hosted-cli/glab-exec-file'
import { acquire, release } from '../requests/glab-request-admission'
import { classifyGlabError } from '../requests/glab-error-classification'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  isUnresolvedSshHostAlias,
  normalizeGitLabRemoteHost
} from '../../../shared/git/remotes/git-remote-host-alias'
import { runCoalescedProbe } from '../../git/remotes/coalesced-probe'
import { NEGATIVE_ENTRY_TTL_MS } from '../../git/remotes/remote-ref-probe-cache'
import { resolveSshConfigHostname } from '../../github/repositories/github-ssh-host-alias-resolution'
import {
  getGlabHostWebLocation,
  KNOWN_HOSTS_FAILURE_INITIAL_BACKOFF_MS,
  type LocalGitExecOptions
} from './gitlab-known-host-probe'
import { encodedProject } from './project-path-encoding'
import {
  parseGitLabProjectRefCandidate,
  stripGitLabSubfolder,
  type ProjectRef,
  type ProjectRefResolution
} from './project-ref-parser'
import { sshProjectResolutions, sshProjectsInFlight } from './ssh-project-resolution-cache'

export async function resolveGitLabSshAliasProjectRef(
  project: ProjectRef,
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: { wslDistro?: string } = {}
): Promise<ProjectRefResolution> {
  if (!isUnresolvedSshHostAlias(project.host)) {
    return { project, settled: true }
  }
  const { hostname } = await resolveSshConfigHostname(project.host, {
    repoPath,
    connectionId,
    wslDistro: localGitOptions.wslDistro
  })
  return hostname
    ? { project: { ...project, host: normalizeGitLabRemoteHost(hostname) }, settled: true }
    : { project: null, settled: false }
}

export function isSshTransportRemote(remoteUrl: string): boolean {
  const trimmed = remoteUrl.trim()
  return /^(?:ssh|git\+ssh):\/\//i.test(trimmed) || !/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
}

export async function resolveGitLabRemoteCandidate(
  remoteUrl: string,
  project: ProjectRef | null,
  repoPath: string,
  connectionId: string | null | undefined,
  localGitOptions: { wslDistro?: string } = {}
): Promise<ProjectRefResolution> {
  if (!project) {
    return { project: null, settled: true }
  }
  return isSshTransportRemote(remoteUrl)
    ? resolveGitLabSshAliasProjectRef(project, repoPath, connectionId, localGitOptions)
    : { project, settled: true }
}

/** HTTP clone URLs include the instance's relative URL root; the API project path starts after it. */
export function resolveGitLabRemoteProjectPath(
  project: ProjectRef,
  remoteUrl: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): ProjectRef {
  if (!/^https?:\/\//i.test(remoteUrl.trim())) {
    return project
  }
  const subfolder = getGlabHostWebLocation(project.host, connectionId, localGitOptions)?.subfolder
  return subfolder ? stripGitLabSubfolder(project, subfolder) : project
}

/** Shares one confirmation across every checkout of a project in the same execution context. */
export async function resolveSshProject(
  candidate: ProjectRef,
  mappedHosts: readonly string[],
  executionKey: string,
  execOptionsForHost: (host: string) => GlabExecOptions
): Promise<ProjectRefResolution> {
  const key = [
    executionKey,
    candidate.host,
    candidate.path.toLowerCase(),
    mappedHosts.join(',')
  ].join('\0')
  const cached = sshProjectResolutions.get(key)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result
  }
  return runCoalescedProbe(sshProjectsInFlight, key, async (ownsKey) => {
    const result = await confirmSshProject(candidate, mappedHosts, execOptionsForHost)
    if (ownsKey()) {
      const ttlMs = result.settled ? NEGATIVE_ENTRY_TTL_MS : KNOWN_HOSTS_FAILURE_INITIAL_BACKOFF_MS
      sshProjectResolutions.set(key, { result, expiresAt: Date.now() + ttlMs })
    }
    return result
  })
}

/** Accept a mapped API host only when every one answered and it alone confirms the project. */
async function confirmSshProject(
  candidate: ProjectRef,
  mappedHosts: readonly string[],
  execOptionsForHost: (host: string) => GlabExecOptions
): Promise<ProjectRefResolution> {
  // GITLAB_SSH_HOST and CI_SERVER_SHELL_SSH_HOST map every host, so only the project read tells them apart.
  const probes = await Promise.allSettled(
    mappedHosts.map((host) => probeSshProject(host, candidate, execOptionsForHost(host)))
  )
  const settled = probes.every((probe) => probe.status === 'fulfilled')
  if (!settled) {
    // A silent host may serve the project too; a sole host has no rival, so its own request reports the failure.
    const project = mappedHosts.length === 1 ? { ...candidate, host: mappedHosts[0] } : null
    return { project, settled }
  }
  const confirmed = probes.flatMap((probe) =>
    probe.status === 'fulfilled' && probe.value ? [probe.value] : []
  )
  return { project: confirmed.length === 1 ? confirmed[0] : null, settled }
}

async function probeSshProject(
  host: string,
  candidate: ProjectRef,
  execOptions: GlabExecOptions
): Promise<ProjectRef | null> {
  await acquire()
  let stdout: string
  try {
    ;({ stdout } = await glabExecFileAsync(
      ['api', `projects/${encodedProject(candidate.path)}`],
      execOptions
    ))
  } catch (error) {
    if (classifyGlabError(errorMessage(error)).type === 'not_found') {
      return null
    }
    throw error
  } finally {
    release()
  }
  const project: unknown = JSON.parse(stdout)
  if (
    !project ||
    typeof project !== 'object' ||
    !('path_with_namespace' in project) ||
    !('ssh_url_to_repo' in project) ||
    typeof project.path_with_namespace !== 'string' ||
    typeof project.ssh_url_to_repo !== 'string'
  ) {
    return null
  }
  const sshRef = parseGitLabProjectRefCandidate(project.ssh_url_to_repo)
  const expectedPath = candidate.path.toLowerCase()
  return sshRef?.host === candidate.host &&
    sshRef.path.toLowerCase() === expectedPath &&
    project.path_with_namespace.toLowerCase() === expectedPath
    ? { host, path: project.path_with_namespace }
    : null
}

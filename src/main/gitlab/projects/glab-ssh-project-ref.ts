import {
  glabExecFileAsync,
  type GlabExecOptions
} from '../../git/command-runner/hosted-cli/glab-exec-file'
import { acquire, release } from '../requests/glab-request-admission'
import { classifyGlabError } from '../requests/glab-error-classification'
import { errorMessage } from '../../../shared/errors/error-message'
import { sshUrlPort } from '../../git/remotes/ssh-alias-remote'
import { runCoalescedProbe } from '../../git/remotes/coalesced-probe'
import { NEGATIVE_ENTRY_TTL_MS } from '../../git/remotes/remote-ref-probe-cache'
import { KNOWN_HOSTS_FAILURE_INITIAL_BACKOFF_MS } from './gitlab-known-host-probe'
import { encodedProject } from './project-path-encoding'
import {
  parseGitLabProjectRefCandidate,
  type ProjectRef,
  type ProjectRefResolution
} from './project-ref-parser'
import { sshProjectResolutions, sshProjectsInFlight } from './ssh-project-resolution-cache'

/** Shares one confirmation across every checkout of a project in the same execution context. `sshPort` must match the port the project names. */
export async function resolveSshProject(
  candidate: ProjectRef,
  mappedHosts: readonly string[],
  executionKey: string,
  execOptionsForHost: (host: string) => GlabExecOptions,
  sshPort?: number
): Promise<ProjectRefResolution> {
  const key = [
    executionKey,
    candidate.host,
    candidate.path.toLowerCase(),
    mappedHosts.join(','),
    sshPort ?? ''
  ].join('\0')
  const cached = sshProjectResolutions.get(key)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result
  }
  return runCoalescedProbe(sshProjectsInFlight, key, async (ownsKey) => {
    const result = await confirmSshProject(candidate, mappedHosts, execOptionsForHost, sshPort)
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
  execOptionsForHost: (host: string) => GlabExecOptions,
  sshPort: number | undefined
): Promise<ProjectRefResolution> {
  // GITLAB_SSH_HOST and CI_SERVER_SHELL_SSH_HOST map every host, so only the project read tells them apart.
  const probes = await Promise.allSettled(
    mappedHosts.map((host) => probeSshProject(host, candidate, execOptionsForHost(host), sshPort))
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

/** The project in GitLab's own SSH URL, if that URL is on `host` and names no port other than `port`. */
export function matchProjectSshUrl(
  sshUrl: string,
  host: string,
  port: number | undefined
): ProjectRef | null {
  const sshRef = parseGitLabProjectRefCandidate(sshUrl)
  const namedPort = sshUrlPort(sshUrl)
  return sshRef?.host === host &&
    (port === undefined || namedPort === undefined || namedPort === port)
    ? sshRef
    : null
}

async function probeSshProject(
  host: string,
  candidate: ProjectRef,
  execOptions: GlabExecOptions,
  sshPort: number | undefined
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
  const sshRef = matchProjectSshUrl(project.ssh_url_to_repo, candidate.host, sshPort)
  const expectedPath = candidate.path.toLowerCase()
  return sshRef?.path.toLowerCase() === expectedPath &&
    project.path_with_namespace.toLowerCase() === expectedPath
    ? { host, path: project.path_with_namespace }
    : null
}

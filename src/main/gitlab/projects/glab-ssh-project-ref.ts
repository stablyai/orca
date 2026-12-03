import {
  glabExecFileAsync,
  type GlabExecOptions
} from '../../git/command-runner/hosted-cli/glab-exec-file'
import { acquire, release } from '../requests/glab-request-admission'
import { classifyGlabError } from '../requests/glab-error-classification'
import { encodedProject } from './project-path-encoding'
import {
  normalizeGitLabHost,
  parseGitLabProjectRefCandidate,
  type ProjectRef
} from './project-ref-parser'

/** A mapped API host could not be read, so the remote's project is unknown rather than missing. */
export class GitLabSshProjectProbeError extends Error {}

/** `complete` is false when an unreachable or unread host could also serve the project, so uniqueness is unproven. */
export type SshProjectResolution = { project: ProjectRef; complete: boolean }

/** Accept the API host whose glab ssh_host serves the remote only when exactly one host confirms the project. */
export async function resolveSshProject(
  candidate: ProjectRef,
  knownHosts: readonly string[],
  execOptions: GlabExecOptions
): Promise<SshProjectResolution | null> {
  const hosts = [...new Set(knownHosts.map(normalizeGitLabHost))]
  const sshHosts = await Promise.all(
    hosts.map((host) =>
      glabExecFileAsync(['config', 'get', 'ssh_host', '--host', host], execOptions).then(
        // CI_SERVER_SHELL_SSH_HOST can carry the SSH port, which remote hosts omit.
        ({ stdout }) => normalizeGitLabHost(stdout).replace(/:\d+$/, ''),
        // An unset ssh_host prints nothing; null marks a host whose mapping could not be read.
        () => null
      )
    )
  )
  const unreadMapping = sshHosts.includes(null)
  const mappedHosts = hosts.filter((_, index) => sshHosts[index] === candidate.host)
  // GITLAB_SSH_HOST and CI_SERVER_SHELL_SSH_HOST map every host, so only the project probe disambiguates.
  const probes = await Promise.allSettled(
    mappedHosts.map((host) => probeSshProject(host, candidate, execOptions))
  )
  const verified = probes.flatMap((probe) =>
    probe.status === 'fulfilled' && probe.value ? [probe.value] : []
  )
  const failure = probes.find((probe) => probe.status === 'rejected')
  if (verified.length === 1) {
    return { project: verified[0], complete: !failure && !unreadMapping }
  }
  if (verified.length === 0 && failure) {
    const reason: unknown = failure.reason
    throw new GitLabSshProjectProbeError(reason instanceof Error ? reason.message : String(reason))
  }
  return null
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
      ['api', '--hostname', host, `projects/${encodedProject(candidate.path)}`],
      execOptions
    ))
  } catch (error) {
    if (
      classifyGlabError(error instanceof Error ? error.message : String(error)).type === 'not_found'
    ) {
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

import {
  glabExecFileAsync,
  type GlabExecOptions
} from '../../git/command-runner/hosted-cli/glab-exec-file'
import { acquire, release } from '../requests/glab-request-admission'
import { classifyGlabError } from '../requests/glab-error-classification'
import { errorMessage } from '../../../shared/errors/error-message'
import { encodedProject } from './project-path-encoding'
import { parseGitLabProjectRefCandidate, type ProjectRef } from './project-ref-parser'

/** Accept a mapped API host only when it alone confirms the project; unsettled answers must not be cached. */
export async function resolveSshProject(
  candidate: ProjectRef,
  mappedHosts: readonly string[],
  execOptionsForHost: (host: string) => GlabExecOptions
): Promise<{ project: ProjectRef | null; settled: boolean }> {
  // GITLAB_SSH_HOST and CI_SERVER_SHELL_SSH_HOST map every host, so only the project read tells them apart.
  const probes = await Promise.allSettled(
    mappedHosts.map((host) => probeSshProject(host, candidate, execOptionsForHost(host)))
  )
  const settled = probes.every((probe) => probe.status === 'fulfilled')
  const confirmed = probes.flatMap((probe) =>
    probe.status === 'fulfilled' && probe.value ? [probe.value] : []
  )
  if (confirmed.length > 0) {
    return { project: confirmed.length === 1 ? confirmed[0] : null, settled }
  }
  // An unreachable sole host still identifies the instance, so the caller's own request reports the failure.
  return {
    project: !settled && mappedHosts.length === 1 ? { ...candidate, host: mappedHosts[0] } : null,
    settled
  }
}

async function probeSshProject(
  host: string,
  candidate: ProjectRef,
  execOptions: GlabExecOptions
): Promise<ProjectRef | null> {
  await acquire()
  let stdout: string
  try {
    // The host is pinned through GITLAB_HOST, because glab rejects a port in --hostname.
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

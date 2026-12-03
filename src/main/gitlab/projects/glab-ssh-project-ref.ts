import {
  glabExecFileAsync,
  type GlabExecOptions
} from '../../git/command-runner/hosted-cli/glab-exec-file'
import { addWslEnvKeys } from '../../../shared/shell/wsl/wsl-env'
import { acquire, glabApiWithHeaders, release } from '../requests/glab-request-admission'
import { encodedProject } from './project-path-encoding'
import {
  normalizeGitLabHost,
  parseGitLabProjectRefCandidate,
  type ProjectRef
} from './project-ref-parser'

export class UnverifiedGitLabSshProjectError extends Error {}

export async function resolveSshProject(
  candidate: ProjectRef,
  knownHosts: readonly string[],
  execOptions: GlabExecOptions,
  isAuthenticated: (host: string) => Promise<boolean>
): Promise<ProjectRef | null> {
  const env = { ...process.env, GLAB_SEND_TELEMETRY: 'false', GLAB_CHECK_UPDATE: 'false' }
  if (execOptions.wslDistro) {
    addWslEnvKeys(env, ['GLAB_SEND_TELEMETRY', 'GLAB_CHECK_UPDATE'])
  }
  const options = {
    ...execOptions,
    env,
    timeout: 5000,
    maxBuffer: 1024 * 1024
  }
  const hosts = [...new Set(knownHosts.map(normalizeGitLabHost))]
  const matches: string[] = []
  await acquire()
  try {
    for (const host of hosts) {
      const { stdout } = await glabExecFileAsync(
        ['config', 'get', 'ssh_host', '--host', host],
        options
      )
      if (normalizeGitLabHost(stdout) === candidate.host) {
        matches.push(host)
      }
    }
    if (matches.length > 1) {
      throw new UnverifiedGitLabSshProjectError()
    }
    const [host] = matches
    if (!host) {
      return null
    }
    if (!(await isAuthenticated(host))) {
      throw new UnverifiedGitLabSshProjectError()
    }
    const project: unknown = await glabApiWithHeaders(
      ['--hostname', host, `projects/${encodedProject(candidate.path)}`],
      options
    )
      .then(({ body }) => JSON.parse(body))
      .catch(() => {
        throw new UnverifiedGitLabSshProjectError()
      })
    if (
      !project ||
      typeof project !== 'object' ||
      !('path_with_namespace' in project) ||
      !('ssh_url_to_repo' in project) ||
      typeof project.path_with_namespace !== 'string' ||
      typeof project.ssh_url_to_repo !== 'string'
    ) {
      throw new UnverifiedGitLabSshProjectError()
    }
    const sshRef = parseGitLabProjectRefCandidate(project.ssh_url_to_repo)
    const expectedPath = candidate.path.toLowerCase()
    if (
      sshRef?.host !== candidate.host ||
      sshRef.path.toLowerCase() !== expectedPath ||
      project.path_with_namespace.toLowerCase() !== expectedPath
    ) {
      throw new UnverifiedGitLabSshProjectError()
    }
    return { host, path: project.path_with_namespace }
  } finally {
    release()
  }
}

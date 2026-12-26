import {
  glabExecFileAsync,
  type GlabExecOptions
} from '../../git/command-runner/hosted-cli/glab-exec-file'
import {
  isGlabHostKnownUnauthenticated,
  parseGlabAuthStatusHosts,
  rememberGlabHostUnauthenticated,
  rememberGlabHostWebLocations,
  type LocalGitExecOptions
} from './gitlab-known-host-probe'
import { normalizeGitLabHost, type ProjectRef } from './project-ref-parser'

/** Whether glab has a login for this host, even one its plain `auth status` omits. */
export async function isGlabConfiguredForRemoteHost(
  execOptions: GlabExecOptions,
  projectRef: Pick<ProjectRef, 'host'>,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<boolean> {
  // Ported hosts rewrite `--hostname` to GITLAB_HOST, which would send env tokens to untrusted remotes.
  if (/:\d+$/.test(normalizeGitLabHost(projectRef.host))) {
    return false
  }
  // Share negative auth results per host across all repository identity misses.
  if (isGlabHostKnownUnauthenticated(projectRef.host, connectionId, localGitOptions)) {
    return false
  }
  try {
    const result = await glabExecFileAsync(
      ['auth', 'status', '--hostname', projectRef.host],
      execOptions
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

import {
  glabExecFileAsync,
  type GlabExecOptions
} from '../../git/command-runner/hosted-cli/glab-exec-file'
import { runCoalescedProbe, type CoalescedProbes } from '../../git/remotes/coalesced-probe'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { parseGlabAuthenticatedHosts } from './glab-auth-status-parsing'
import { pinGlabHost } from './ssh-aliased-glab-hosts'
import {
  getGlabConfiguredHosts,
  isGlabHostKnownUnauthenticated,
  knownHostsExecutionKey,
  parseGlabAuthStatusHosts,
  rememberGlabConfiguredHost,
  rememberGlabHostUnauthenticated,
  rememberGlabHostWebLocations,
  type LocalGitExecOptions
} from './gitlab-known-host-probe'
import { normalizeGitLabHost, type ProjectRef } from './project-ref-parser'

const GLAB_LOGIN_PROBE_TIMEOUT_MS = 10_000
const storedLoginProbes: CoalescedProbes<boolean> = new Map()

/** Whether glab stores a login for this exact host[:port] besides its default host; if so, later calls name it. */
export async function hasStoredGlabLogin(
  rawHost: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  options: { ignoreCachedMiss?: boolean } = {}
): Promise<boolean> {
  const host = normalizeGitLabHost(rawHost)
  if (getGlabConfiguredHosts(connectionId, localGitOptions).includes(host)) {
    return true
  }
  // Kept apart from the repository probe's misses, which also accept an expired login.
  const missKey = `stored-login:${host}`
  if (
    !options.ignoreCachedMiss &&
    isGlabHostKnownUnauthenticated(missKey, connectionId, localGitOptions)
  ) {
    return false
  }
  const key = `${knownHostsExecutionKey(connectionId, localGitOptions)}\0${host}`
  return runCoalescedProbe(storedLoginProbes, key, async () => {
    const loggedIn = await probeStoredGlabLogin(host, {
      timeout: GLAB_LOGIN_PROBE_TIMEOUT_MS,
      ...(connectionId ? {} : { allowDefaultWslFallback: false, ...localGitOptions })
    })
    if (loggedIn) {
      rememberGlabConfiguredHost(host, connectionId, localGitOptions)
      pinGlabHost(host)
    } else {
      rememberGlabHostUnauthenticated(missKey, connectionId, localGitOptions)
    }
    return loggedIn
  })
}

async function probeStoredGlabLogin(host: string, execOptions: GlabExecOptions): Promise<boolean> {
  try {
    // glab sends an environment token to every host; asking for an unconfigured one reveals it.
    const envToken = await glabExecFileAsync(
      ['config', 'get', 'token', '--host', 'orca.invalid'],
      execOptions
    )
    if (envToken.stdout.trim()) {
      return false
    }
  } catch {
    return false
  }
  let output: string
  try {
    // One argument, so a ported host is not rewritten to GITLAB_HOST; glab contacts only configured hosts.
    const { stdout, stderr } = await glabExecFileAsync(
      ['auth', 'status', `--hostname=${host}`],
      execOptions
    )
    output = `${stdout}\n${stderr}`
  } catch (error) {
    const { stdout, stderr } = extractExecError(error)
    output = `${stdout}\n${stderr}`
  }
  return parseGlabAuthenticatedHosts(output).includes(host)
}

/** Whether glab has a login for this host, even one its plain `auth status` omits. */
export async function isGlabConfiguredForRemoteHost(
  execOptions: GlabExecOptions,
  projectRef: Pick<ProjectRef, 'host'>,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<boolean> {
  // Ported hosts rewrite `--hostname` to GITLAB_HOST, which would send env tokens to untrusted remotes.
  if (/:\d+$/.test(normalizeGitLabHost(projectRef.host))) {
    return hasStoredGlabLogin(projectRef.host, connectionId, localGitOptions)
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

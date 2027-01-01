import {
  glabExecFileAsync,
  type GlabExecOptions
} from '../../git/command-runner/hosted-cli/glab-exec-file'
import { runCoalescedProbe } from '../../git/remotes/coalesced-probe'
import { NEGATIVE_ENTRY_TTL_MS } from '../../git/remotes/remote-ref-probe-cache'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { parseGlabAuthenticatedHosts, parseGlabHostWebLocations } from './glab-auth-status-parsing'
import {
  isStoredGlabLogin,
  rememberStoredGlabLogin,
  stopNamingGitLabCom
} from './ssh-aliased-glab-hosts'
import {
  allHostsProbes,
  allHostsRetryAt,
  getGlabConfiguredHosts,
  getGlabHostWebLocations,
  GLAB_KNOWN_HOSTS_TIMEOUT_MS,
  glabRunKey,
  isCompletedGlabFailure,
  isGlabHostKnownUnauthenticated,
  knownHostsExecutionKey,
  parseGlabAuthStatusHosts,
  rememberGlabHostUnauthenticated,
  rememberGlabHostWebLocations,
  storedLoginProbes,
  type LocalGitExecOptions
} from './gitlab-known-host-probe'
import { normalizeGitLabHost, type ProjectRef } from './project-ref-parser'

const GLAB_LOGIN_PROBE_TIMEOUT_MS = 10_000

/** Whether glab stores a login for this exact host[:port] besides its default host; if so, later calls name it. */
export async function hasStoredGlabLogin(
  rawHost: string,
  repoPath: string | undefined,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  options: { ignoreCachedMiss?: boolean } = {}
): Promise<boolean> {
  const host = normalizeGitLabHost(rawHost)
  const runKey = glabRunKey(repoPath, connectionId, localGitOptions)
  // This check would ask the Windows glab, but the repository's calls run in its distro.
  if (runKey !== knownHostsExecutionKey(connectionId, localGitOptions)) {
    return false
  }
  if (
    getGlabConfiguredHosts(connectionId, localGitOptions).includes(host) ||
    isStoredGlabLogin(host, runKey)
  ) {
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
  return runCoalescedProbe(storedLoginProbes, `${runKey}\0${host}`, async (ownsKey) => {
    const authStatus = await readStoredGlabLogin(host, runKey, {
      timeout: GLAB_LOGIN_PROBE_TIMEOUT_MS,
      ...(connectionId ? {} : { allowDefaultWslFallback: false, ...localGitOptions })
    })
    if (!ownsKey()) {
      // A preflight refresh cleared the logins meanwhile, so this answer may be outdated.
      return hasStoredGlabLogin(host, repoPath, connectionId, localGitOptions, options)
    }
    if (authStatus === null) {
      rememberGlabHostUnauthenticated(missKey, connectionId, localGitOptions)
      return false
    }
    rememberStoredGlabLogin(host, runKey, parseGlabHostWebLocations(authStatus).get(host))
    return true
  })
}

/** Also true when glab cannot tell. */
async function mayHoldEnvironmentToken(
  runKey: string,
  execOptions: GlabExecOptions
): Promise<boolean> {
  try {
    // glab sends an environment token to every host; asking for an unconfigured one reveals it.
    const envToken = await glabExecFileAsync(
      ['config', 'get', 'token', '--host', 'orca.invalid'],
      execOptions
    )
    if (!envToken.stdout.trim()) {
      return false
    }
    stopNamingGitLabCom(runKey)
  } catch {
    // Treated as a token.
  }
  return true
}

/** Learns the `ssh_host` of logins that a plain `auth status` omits when glab defaults to a self-managed host. */
export async function learnOmittedGlabHosts(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<void> {
  const runKey = glabRunKey(repoPath, connectionId, localGitOptions)
  if (
    runKey !== knownHostsExecutionKey(connectionId, localGitOptions) ||
    !getGlabHostWebLocations(connectionId, localGitOptions) ||
    (allHostsRetryAt.get(runKey) ?? 0) > Date.now()
  ) {
    return
  }
  const lastRunFailed = allHostsRetryAt.has(runKey)
  const probe = runCoalescedProbe(allHostsProbes, runKey, async (ownsKey) => {
    const output = await readAllGlabHosts(runKey, {
      timeout: GLAB_KNOWN_HOSTS_TIMEOUT_MS,
      ...(connectionId ? {} : { allowDefaultWslFallback: false, ...localGitOptions })
    })
    if (!ownsKey()) {
      return
    }
    allHostsRetryAt.set(runKey, output === null ? Date.now() + NEGATIVE_ENTRY_TTL_MS : Infinity)
    rememberGlabHostWebLocations(output ?? '', connectionId, localGitOptions, {
      keepSshHostMatches: true
    })
  })
  if (lastRunFailed) {
    // An unreachable instance may hold it up again; a later lookup reads what it learns.
    void probe.catch(() => {})
    return
  }
  await probe
}

async function readAllGlabHosts(
  runKey: string,
  execOptions: GlabExecOptions
): Promise<string | null> {
  if (await mayHoldEnvironmentToken(runKey, execOptions)) {
    return null
  }
  try {
    const { stdout, stderr } = await glabExecFileAsync(['auth', 'status', '--all'], execOptions)
    return `${stdout}\n${stderr}`
  } catch (error) {
    // One expired login fails the command, and glab before 1.79 rejects the flag.
    const { stdout, stderr } = extractExecError(error)
    return isCompletedGlabFailure(error) ? `${stdout}\n${stderr}` : null
  }
}

/** glab's `auth status` output for this host, or null without a stored login. */
async function readStoredGlabLogin(
  host: string,
  runKey: string,
  execOptions: GlabExecOptions
): Promise<string | null> {
  if (await mayHoldEnvironmentToken(runKey, execOptions)) {
    return null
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
  return parseGlabAuthenticatedHosts(output).includes(host) ? output : null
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
    return hasStoredGlabLogin(projectRef.host, execOptions.cwd, connectionId, localGitOptions)
  }
  // Share negative auth results per host across all repository identity misses.
  if (isGlabHostKnownUnauthenticated(projectRef.host, connectionId, localGitOptions)) {
    return false
  }
  // `auth status --hostname` would send an environment token to this unverified host.
  const runKey = glabRunKey(execOptions.cwd, connectionId, localGitOptions)
  if (await mayHoldEnvironmentToken(runKey, execOptions)) {
    const stored = await hasStoredGlabLogin(
      projectRef.host,
      execOptions.cwd,
      connectionId,
      localGitOptions
    )
    if (!stored) {
      rememberGlabHostUnauthenticated(projectRef.host, connectionId, localGitOptions)
    }
    return stored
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

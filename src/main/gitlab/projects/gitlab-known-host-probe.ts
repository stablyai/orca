import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { BoundedMap } from '#shared/collections/bounded-map'
import { runCoalescedProbe, type CoalescedProbes } from '../../git/remotes/coalesced-probe'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { NEGATIVE_ENTRY_TTL_MS } from '../../git/remotes/remote-ref-probe-cache'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import { DEFAULT_GITLAB_HOSTS, normalizeGitLabHost } from './project-ref-parser'
import {
  parseGlabAuthenticatedHosts,
  parseGlabAuthStatusHostHeader,
  parseGlabHostWebLocations,
  type GlabHostWebLocation
} from './glab-auth-status-parsing'
import { projectRefCache } from './project-ref-cache'
import { clearProjectRefProbes } from './project-ref-inflight'
import { clearSshAliasedGlabHosts } from './ssh-aliased-glab-hosts'
import { clearSshProjectResolutions } from './ssh-project-resolution-cache'
import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'

export type LocalGitExecOptions = {
  wslDistro?: string
  admissionTier?: GitAdmissionTier
}

export const GLAB_KNOWN_HOSTS_TIMEOUT_MS = 10_000
const UNAUTHENTICATED_HOSTS_MAX_ENTRIES = 128
export const KNOWN_HOSTS_CACHE_MAX_ENTRIES = 128
export const KNOWN_HOSTS_FAILURE_INITIAL_BACKOFF_MS = 15_000
const knownHostsCacheByExecutionContext = new Map<string, readonly string[]>()
// Actual glab-configured/authenticated hosts without the synthetic DEFAULT_GITLAB_HOSTS fallback.
const configuredHostsByExecutionContext = new Map<string, readonly string[]>()
// Failed probes back off exponentially (capped) so locked keyrings are not re-prompted on every poll.
const knownHostsFailureBackoff = new Map<
  string,
  { retryAt: number; delayMs: number; hosts: readonly string[] }
>()
const knownHostsInFlightByExecutionContext: CoalescedProbes<readonly string[]> = new Map()
export const defaultHostProbes: CoalescedProbes<string | null> = new Map()
export const storedLoginProbes: CoalescedProbes<boolean> = new Map()
export const allHostsProbes: CoalescedProbes<void> = new Map()
/** When `auth status --all` may run again per execution context; a finished run is never repeated. */
export const allHostsRetryAt = new Map<string, number>()
// Read from the same auth status output as the host inventory.
const hostWebLocationsByExecutionContext = new BoundedMap<
  string,
  ReadonlyMap<string, GlabHostWebLocation>
>({
  maxEntries: KNOWN_HOSTS_CACHE_MAX_ENTRIES
})
const unauthenticatedHostExpiries = new Map<string, number>()

export function knownHostsExecutionKey(
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): string {
  if (connectionId) {
    return `connection:${connectionId}`
  }
  return localGitOptions.wslDistro ? `wsl:${localGitOptions.wslDistro}` : 'native'
}

/** Where glab runs for this repository: a WSL path runs in its distro even when the options name none. */
export function glabRunKey(
  repoPath: string | undefined,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions
): string {
  const pathDistro = wslDistroForCommand(repoPath)
  const optionsNameIt =
    !pathDistro || pathDistro.toLowerCase() === localGitOptions.wslDistro?.toLowerCase()
  return knownHostsExecutionKey(
    connectionId,
    optionsNameIt ? localGitOptions : { wslDistro: pathDistro }
  )
}

/** @internal - exposed for tests only */
export function _resetKnownHostsCache(): void {
  knownHostsCacheByExecutionContext.clear()
  configuredHostsByExecutionContext.clear()
  knownHostsInFlightByExecutionContext.clear()
  defaultHostProbes.clear()
  storedLoginProbes.clear()
  allHostsProbes.clear()
  allHostsRetryAt.clear()
  knownHostsFailureBackoff.clear()
  hostWebLocationsByExecutionContext.clear()
  unauthenticatedHostExpiries.clear()
  clearSshAliasedGlabHosts()
  clearSshProjectResolutions()
  // Cached projects rely on the logins cleared above.
  projectRefCache.clear()
  clearProjectRefProbes()
}

function trimKnownHostsCache(): void {
  while (knownHostsCacheByExecutionContext.size > KNOWN_HOSTS_CACHE_MAX_ENTRIES) {
    const oldest = knownHostsCacheByExecutionContext.keys().next()
    if (oldest.done) {
      break
    }
    knownHostsCacheByExecutionContext.delete(oldest.value)
    configuredHostsByExecutionContext.delete(oldest.value)
  }
}

function unauthenticatedHostKey(
  host: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): string {
  return `${knownHostsExecutionKey(connectionId, localGitOptions)}\0${normalizeGitLabHost(host)}`
}

/** Share negative host-auth probes across repositories until expiry, avoiding a subprocess per repo on each poll. */
export function isGlabHostKnownUnauthenticated(
  host: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): boolean {
  const key = unauthenticatedHostKey(host, connectionId, localGitOptions)
  const expiresAt = unauthenticatedHostExpiries.get(key)
  if (expiresAt === undefined) {
    return false
  }
  if (expiresAt > Date.now()) {
    return true
  }
  unauthenticatedHostExpiries.delete(key)
  return false
}

export function rememberGlabHostUnauthenticated(
  host: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): void {
  unauthenticatedHostExpiries.set(
    unauthenticatedHostKey(host, connectionId, localGitOptions),
    Date.now() + NEGATIVE_ENTRY_TTL_MS
  )
  while (unauthenticatedHostExpiries.size > UNAUTHENTICATED_HOSTS_MAX_ENTRIES) {
    const oldestKey = unauthenticatedHostExpiries.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    unauthenticatedHostExpiries.delete(oldestKey)
  }
}

/** Actual hosts discovered from glab auth status (excludes synthetic defaults). */
export function getGlabConfiguredHosts(
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): readonly string[] {
  const key = knownHostsExecutionKey(connectionId, localGitOptions)
  const configured = configuredHostsByExecutionContext.get(key) ?? []
  const partial = knownHostsFailureBackoff.get(key)?.hosts ?? []
  return partial.length === 0 ? configured : Array.from(new Set([...configured, ...partial]))
}

export function getGlabHostWebLocations(
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): ReadonlyMap<string, GlabHostWebLocation> | undefined {
  return hostWebLocationsByExecutionContext.get(
    knownHostsExecutionKey(connectionId, localGitOptions)
  )
}

/** Force one coalesced re-probe when backoff allows so mid-session glab logins are picked up. */
export async function refreshGlabKnownHosts(
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<readonly string[]> {
  const key = knownHostsExecutionKey(connectionId, localGitOptions)
  if ((knownHostsFailureBackoff.get(key)?.retryAt ?? 0) > Date.now()) {
    return knownHostsCacheByExecutionContext.get(key) ?? [...DEFAULT_GITLAB_HOSTS]
  }
  return runCoalescedProbe(knownHostsInFlightByExecutionContext, key, (ownsKey) =>
    probeGlabKnownHosts(key, ownsKey, connectionId, localGitOptions)
  )
}

/** SSH remotes carry neither the scheme, port nor mount of the host's web UI; glab does. */
export function getGlabHostWebLocation(
  host: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): GlabHostWebLocation | undefined {
  return hostWebLocationsByExecutionContext
    .get(knownHostsExecutionKey(connectionId, localGitOptions))
    ?.get(normalizeGitLabHost(host))
}

/** API hosts whose glab `ssh_host` serves remotes on this SSH host, except gitlab.com (ignored as GITLAB_HOST); like glab, a host that is itself configured is used directly. */
export function getGlabHostsForSshHost(
  sshHost: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): string[] {
  const key = knownHostsExecutionKey(connectionId, localGitOptions)
  const isApiHost = getGlabHostWebLocation(sshHost, connectionId, localGitOptions) !== undefined
  const locations = isApiHost ? undefined : hostWebLocationsByExecutionContext.get(key)
  return [...(locations ?? [])]
    .filter(([, location]) => location.sshHost === normalizeGitLabHost(sshHost))
    .map(([host]) => host)
    .filter((host) => !DEFAULT_GITLAB_HOSTS.some((defaultHost) => defaultHost === host))
}

export function rememberGlabHostWebLocations(
  authStatusOutput: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  options: { keepSshHostMatches?: boolean } = {}
): void {
  const parsed = parseGlabHostWebLocations(authStatusOutput)
  if (options.keepSshHostMatches) {
    const stored = getGlabHostWebLocations(connectionId, localGitOptions)
    for (const [host, { sshHost }] of parsed) {
      // Every login mapped to an SSH host must answer, so an added one could break a working match.
      if (
        sshHost &&
        !stored?.has(host) &&
        getGlabHostsForSshHost(sshHost, connectionId, localGitOptions).length > 0
      ) {
        parsed.delete(host)
      }
    }
  }
  if (parsed.size === 0) {
    return
  }
  const key = knownHostsExecutionKey(connectionId, localGitOptions)
  hostWebLocationsByExecutionContext.set(
    key,
    new Map([...(hostWebLocationsByExecutionContext.peek(key) ?? []), ...parsed])
  )
}

// A completed push must not wait for another glab auth probe.
export function isCachedGlabHost(host: string, localGitOptions: LocalGitExecOptions): boolean {
  const key = knownHostsExecutionKey(undefined, localGitOptions)
  const hosts =
    knownHostsCacheByExecutionContext.get(key) ?? knownHostsFailureBackoff.get(key)?.hosts
  return hosts?.includes(normalizeGitLabHost(host)) ?? false
}

export function getGlabPartialHosts(
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): readonly string[] {
  return (
    knownHostsFailureBackoff.get(knownHostsExecutionKey(connectionId, localGitOptions))?.hosts ?? []
  )
}

export function rememberGlabKnownHosts(
  hosts: readonly string[],
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): void {
  const key = knownHostsExecutionKey(connectionId, localGitOptions)
  const partial = knownHostsFailureBackoff.get(key)
  knownHostsFailureBackoff.delete(key)
  const cached = knownHostsCacheByExecutionContext.get(key) ?? DEFAULT_GITLAB_HOSTS
  const seen = new Set(cached.map(normalizeGitLabHost))
  const additions: string[] = []
  for (const host of hosts) {
    const normalizedHost = normalizeGitLabHost(host)
    if (seen.has(normalizedHost)) {
      continue
    }
    seen.add(normalizedHost)
    additions.push(normalizedHost)
    unauthenticatedHostExpiries.delete(
      unauthenticatedHostKey(normalizedHost, connectionId, localGitOptions)
    )
  }
  if (additions.length === 0) {
    if (!knownHostsCacheByExecutionContext.has(key) && partial?.hosts.length) {
      knownHostsFailureBackoff.set(key, { hosts: partial.hosts, retryAt: 0, delayMs: 0 })
    }
    return
  }
  knownHostsCacheByExecutionContext.set(
    key,
    Array.from(new Set([...cached, ...additions, ...(partial?.hosts ?? [])]))
  )
  const prevConfigured = configuredHostsByExecutionContext.get(key) ?? []
  configuredHostsByExecutionContext.set(
    key,
    Array.from(new Set([...prevConfigured, ...additions, ...(partial?.hosts ?? [])]))
  )
  trimKnownHostsCache()
}

export async function getGlabKnownHosts(
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<readonly string[]> {
  const key = knownHostsExecutionKey(connectionId, localGitOptions)
  const cached = knownHostsCacheByExecutionContext.get(key)
  if (cached) {
    knownHostsCacheByExecutionContext.delete(key)
    knownHostsCacheByExecutionContext.set(key, cached)
    return cached
  }
  if ((knownHostsFailureBackoff.get(key)?.retryAt ?? 0) > Date.now()) {
    return [...DEFAULT_GITLAB_HOSTS]
  }
  // Retire wedged probes so later retries can discover recovered auth.
  return runCoalescedProbe(knownHostsInFlightByExecutionContext, key, (ownsKey) =>
    probeGlabKnownHosts(key, ownsKey, connectionId, localGitOptions)
  )
}

async function probeGlabKnownHosts(
  key: string,
  ownsKey: () => boolean,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<readonly string[]> {
  try {
    // Isolate native, WSL and connection probe state; bound each auth subprocess.
    const { stdout, stderr } = await glabExecFileAsync(['auth', 'status'], {
      timeout: GLAB_KNOWN_HOSTS_TIMEOUT_MS,
      // Native probes must not cache default-distro auth; connection-keyed API calls retain that same fallback.
      ...(connectionId ? {} : { allowDefaultWslFallback: false }),
      ...(!connectionId && localGitOptions.wslDistro
        ? { wslDistro: localGitOptions.wslDistro }
        : {}),
      ...(localGitOptions.admissionTier ? { admissionTier: localGitOptions.admissionTier } : {})
    })
    const output = `${stdout}\n${stderr}`
    const hosts = parseGlabAuthStatusHosts(output)
    const remembered = knownHostsCacheByExecutionContext.get(key) ?? []
    const prevConfigured = configuredHostsByExecutionContext.get(key) ?? []
    const partial = knownHostsFailureBackoff.get(key)?.hosts ?? []
    const merged = Array.from(
      new Set([...DEFAULT_GITLAB_HOSTS, ...remembered, ...partial, ...hosts])
    )
    if (ownsKey()) {
      knownHostsFailureBackoff.delete(key)
      knownHostsCacheByExecutionContext.set(key, merged)
      configuredHostsByExecutionContext.set(
        key,
        Array.from(new Set([...prevConfigured, ...partial, ...hosts]))
      )
      trimKnownHostsCache()
      rememberGlabHostWebLocations(output, connectionId, localGitOptions)
    }
    return merged
  } catch (error) {
    if (ownsKey()) {
      const { stdout, stderr } = extractExecError(error)
      const completed = isCompletedGlabFailure(error)
      const output = `${stdout}\n${stderr}`
      rememberKnownHostsFailure(key, completed ? parseGlabAuthenticatedHosts(output) : [])
      if (completed) {
        rememberGlabHostWebLocations(output, connectionId, localGitOptions)
      }
    }
    return knownHostsCacheByExecutionContext.get(key) ?? [...DEFAULT_GITLAB_HOSTS]
  }
}

export function isCompletedGlabFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'number' &&
    error.code !== 0 &&
    'killed' in error &&
    error.killed === false &&
    'signal' in error &&
    error.signal === null &&
    'outputTruncated' in error &&
    error.outputTruncated === false &&
    error.name !== 'AbortError'
  )
}

function rememberKnownHostsFailure(key: string, hosts: readonly string[]): void {
  const partial = knownHostsFailureBackoff.get(key)?.hosts ?? []
  const previousDelayMs = knownHostsFailureBackoff.get(key)?.delayMs
  const delayMs = previousDelayMs
    ? Math.min(previousDelayMs * 2, NEGATIVE_ENTRY_TTL_MS)
    : KNOWN_HOSTS_FAILURE_INITIAL_BACKOFF_MS
  knownHostsFailureBackoff.delete(key)
  knownHostsFailureBackoff.set(key, {
    retryAt: Date.now() + delayMs,
    delayMs,
    hosts: Array.from(new Set([...partial, ...hosts]))
  })
  while (knownHostsFailureBackoff.size > KNOWN_HOSTS_CACHE_MAX_ENTRIES) {
    const oldestKey = knownHostsFailureBackoff.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    knownHostsFailureBackoff.delete(oldestKey)
  }
}

export function parseGlabAuthStatusHosts(output: string): string[] {
  const hosts = new Set(parseGlabAuthenticatedHosts(output))
  for (const line of stripAnsiEscapeSequences(output).split(/\r?\n/)) {
    const host = parseGlabAuthStatusHostHeader(line)
    if (host) {
      hosts.add(host)
    }
  }
  return Array.from(hosts)
}

import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { runCoalescedProbe } from '../../git/remotes/coalesced-probe'
import {
  defaultHostProbes,
  getGlabConfiguredHosts,
  getGlabHostWebLocations,
  getGlabKnownHosts,
  glabRunKey,
  knownHostsExecutionKey,
  refreshGlabKnownHosts,
  type LocalGitExecOptions
} from './gitlab-known-host-probe'
import { hasStoredGlabLogin } from './glab-remote-host-login'
import { rememberAuthorizedGlabProject } from './ssh-aliased-glab-hosts'
import { normalizeGitLabHost, type ProjectRef } from './project-ref-parser'

const GLAB_DEFAULT_HOST_TIMEOUT_MS = 5_000
const GITLAB_ENV_HOST_KEYS = ['GITLAB_HOST', 'GL_HOST', 'GITLAB_URI'] as const

function parseHostFromValue(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return normalizeGitLabHost(new URL(trimmed).host)
    } catch {
      return null
    }
  }
  const withoutTrailingSlash = trimmed.replace(/\/+$/, '')
  if (withoutTrailingSlash.includes('/') || withoutTrailingSlash.includes('\\')) {
    return null
  }
  return normalizeGitLabHost(withoutTrailingSlash)
}

/** Reject flag-like values, schemes, paths, whitespace, or control characters in a host string. */
export function normalizeValidGitLabHost(rawHost: string): string | null {
  const normalized = normalizeGitLabHost(rawHost)
  if (!normalized || normalized.startsWith('-')) {
    return null
  }
  if (/[\s/\\@#?%]/.test(normalized)) {
    return null
  }
  try {
    // URL drops a scheme's default port, so `host:443` only survives as http and `host:80` as https.
    const isHost = ['https', 'http'].some(
      (scheme) => new URL(`${scheme}://${normalized}`).host === normalized
    )
    return isHost ? normalized : null
  } catch {
    return null
  }
}

function matchConfiguredHost(
  normalizedHost: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): string | null {
  const configured = getGlabConfiguredHosts(connectionId, localGitOptions)
  if (configured.includes(normalizedHost)) {
    return normalizedHost
  }
  const locations = getGlabHostWebLocations(connectionId, localGitOptions)
  if (locations) {
    for (const [glabHost, location] of locations) {
      if (!location.origin) {
        continue
      }
      try {
        if (new URL(location.origin).host.toLowerCase() === normalizedHost) {
          return normalizeGitLabHost(glabHost)
        }
      } catch {
        // Ignore malformed origins in cached web locations.
      }
    }
  }
  return null
}

function readNativeEnvDefaultHost(): string | null {
  for (const key of GITLAB_ENV_HOST_KEYS) {
    const value = process.env[key]
    if (!value) {
      continue
    }
    const parsed = parseHostFromValue(value)
    if (parsed) {
      return parsed
    }
  }
  return null
}

async function readGlabDefaultHost(
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<string | null> {
  if (!connectionId && !localGitOptions.wslDistro) {
    const envHost = readNativeEnvDefaultHost()
    if (envHost) {
      return envHost
    }
  }
  return runCoalescedProbe(
    defaultHostProbes,
    knownHostsExecutionKey(connectionId, localGitOptions),
    async () => {
      try {
        const { stdout } = await glabExecFileAsync(['config', 'get', 'host'], {
          timeout: GLAB_DEFAULT_HOST_TIMEOUT_MS,
          ...(connectionId ? {} : { allowDefaultWslFallback: false }),
          ...(!connectionId && localGitOptions.wslDistro
            ? { wslDistro: localGitOptions.wslDistro }
            : {}),
          ...(localGitOptions.admissionTier ? { admissionTier: localGitOptions.admissionTier } : {})
        })
        return parseHostFromValue(stdout)
      } catch {
        return null
      }
    }
  )
}

/**
 * Authorizes a caller-supplied GitLab host (pasted link or explicit projectRef) against hosts
 * configured in glab (or glab's default/env host) with exact host:port matching, preventing
 * environment tokens from being sent to arbitrary hosts.
 */
export async function resolveAuthorizedGlabHost(
  rawHost: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  options: { refreshOnMiss?: boolean; repoPath?: string } = {}
): Promise<string | null> {
  const normalizedHost = normalizeValidGitLabHost(rawHost)
  if (!normalizedHost) {
    return null
  }

  await getGlabKnownHosts(connectionId, localGitOptions)
  const initialMatch = matchConfiguredHost(normalizedHost, connectionId, localGitOptions)
  if (initialMatch) {
    return initialMatch
  }

  const defaultHost = await readGlabDefaultHost(connectionId, localGitOptions)
  if (defaultHost && defaultHost === normalizedHost) {
    return normalizedHost
  }

  if (
    await hasStoredGlabLogin(normalizedHost, options.repoPath, connectionId, localGitOptions, {
      ignoreCachedMiss: options.refreshOnMiss
    })
  ) {
    return normalizedHost
  }

  if (options.refreshOnMiss) {
    await refreshGlabKnownHosts(connectionId, localGitOptions)
    return matchConfiguredHost(normalizedHost, connectionId, localGitOptions)
  }

  return null
}

export async function resolveAuthorizedGlabProjectRef(
  repoPath: string,
  projectRef: ProjectRef,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  options: { refreshOnMiss?: boolean } = {}
): Promise<ProjectRef | null> {
  const authorizedHost = await resolveAuthorizedGlabHost(
    projectRef.host,
    connectionId,
    localGitOptions,
    { ...options, repoPath }
  )
  if (!authorizedHost) {
    return null
  }
  const project = { ...projectRef, host: authorizedHost }
  const runKey = glabRunKey(repoPath, connectionId, localGitOptions)
  // A WSL path can run another glab than the one that authorized the host.
  if (runKey === knownHostsExecutionKey(connectionId, localGitOptions)) {
    rememberAuthorizedGlabProject(project, runKey)
  }
  return project
}

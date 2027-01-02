import type { WslPreflightTarget } from './preflight-wsl-agent-detection'
import { rethrowWslRefusal } from './preflight-wsl-stop-check'
import { execCommandInWslOrThrow, execLocalPreflightCommandOrThrow } from './preflight-command-exec'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import {
  getGhRateLimitBlockedUntilMs,
  ghRateLimitScopeKey,
  isGhPrimaryRateLimitStderr,
  notifyGhPrimaryRateLimit
} from '../git/command-runner/hosted-cli/gh-rate-limit-breaker'
import { GH_NOT_LOGGED_IN } from '../git/command-runner/hosted-cli/github-cli-host-fallback'
import { extractExecError } from '../git/command-runner/process-capture/exec-error'
import { noteRepositoryRateLimitSpend } from '../github/api/rate-limit'
import { DEFAULT_GITLAB_HOSTS } from '../gitlab/projects/project-ref-parser'
import { parseGlabAuthenticatedHosts } from '../gitlab/projects/glab-auth-status-parsing'
import { isRejectedGlabToken } from '../gitlab/requests/glab-error-classification'
import type { ProviderCliStatus } from '#shared/rpc-contract/preflight/preflight-rpc-results'

export type HostedCliAuthResult = boolean | Omit<ProviderCliStatus, 'installed'>

export type HostedCliAuthProbeTarget = {
  wslTarget?: WslPreflightTarget | null
  binary?: string | null
  onWslAuthTimeout?: () => void
}

// A stored-token read takes ~0.1s; a short budget keeps a hung keyring inside the 15s remote preflight call.
const STORED_TOKEN_READ_TIMEOUT_MS = 2_000

function isTimeout(error: unknown): boolean {
  return error instanceof Error && 'timedOut' in error && error.timedOut === true
}

function readLocally(binary: string, args: string[], extraEnv?: Record<string, string>) {
  return execLocalPreflightCommandOrThrow(binary, args, {
    configuredProxy: true,
    terminationBarrier: true,
    timeoutMs: STORED_TOKEN_READ_TIMEOUT_MS,
    extraEnv
  })
}

// auth status checks online, so after its timeout ask for a locally stored token; the token is never kept or logged.
async function hasStoredToken(
  binary: string,
  args: string[],
  extraEnv?: Record<string, string>
): Promise<boolean | undefined> {
  try {
    const { stdout } = await readLocally(binary, args, extraEnv)
    return stdout.trim() !== ''
  } catch (error) {
    return !isTimeout(error) && GH_NOT_LOGGED_IN.test(extractExecError(error).stderr)
      ? false
      : undefined
  }
}

// Local auth must use the verified binary, bypassing dead PATH shims; WSL resolves inside its guest (#22975).
export async function isGhAuthenticated(
  probe: HostedCliAuthProbeTarget,
  previousAuthenticated?: boolean
): Promise<boolean> {
  const result = await probeGhAuthentication(probe, previousAuthenticated)
  return typeof result === 'boolean' ? result : result.authenticated
}

/** Preserve the optimistic fallback separately from a verified sign-in. */
export async function probeGhAuthentication(
  probe: HostedCliAuthProbeTarget,
  previousAuthenticated?: boolean
): Promise<boolean | { authenticated: boolean; authRetryAt: number }> {
  const ghHost = process.env.GH_HOST?.trim() || 'github.com'
  const wslDistro = probe.wslTarget?.distro
  const scope = probe.wslTarget
    ? wslDistro
      ? ghRateLimitScopeKey(`wsl:${wslDistro.toLowerCase()}`, ghHost)
      : null
    : ghRateLimitScopeKey('native', ghHost)
  const blockedUntil = scope && getGhRateLimitBlockedUntilMs('core', Date.now(), scope)
  if (blockedUntil) {
    return { authenticated: previousAuthenticated ?? true, authRetryAt: blockedUntil }
  }
  try {
    await (probe.wslTarget
      ? execCommandInWslOrThrow(probe.wslTarget, `${quotePosixShell('gh')} auth status`)
      : execLocalPreflightCommandOrThrow(probe.binary ?? 'gh', ['auth', 'status'], {
          configuredProxy: true,
          terminationBarrier: true
        }))
    if (!probe.wslTarget) {
      noteRepositoryRateLimitSpend({ host: ghHost }, 'core', 1)
    }
    return true
  } catch (error) {
    rethrowWslRefusal(error)
    if (isTimeout(error)) {
      if (probe.wslTarget) {
        probe.onWslAuthTimeout?.()
        return false
      }
      // gh 2.17+; only an expiring token makes it call out, as auth status does.
      const stored = await hasStoredToken(probe.binary ?? 'gh', ['auth', 'token'])
      return stored ?? previousAuthenticated ?? false
    }
    // Some nonzero auth results retain success markers; preserve compatibility with partial output.
    const stdout = (error as { stdout?: string }).stdout ?? ''
    const stderr = (error as { stderr?: string }).stderr ?? ''
    const output = `${stdout}\n${stderr}`
    if (scope && isGhPrimaryRateLimitStderr(output)) {
      notifyGhPrimaryRateLimit('core', scope)
      return {
        authenticated: previousAuthenticated ?? true,
        authRetryAt: getGhRateLimitBlockedUntilMs('core', Date.now(), scope) ?? Date.now() + 1000
      }
    }
    return output.includes('Logged in') || output.includes('Active account: true')
  }
}

// Stops glab's update check and telemetry calling out during local reads.
const GLAB_LOCAL_READ_ENV = { GLAB_CHECK_UPDATE: 'false', GLAB_SEND_TELEMETRY: 'false' }

// glab 1.125+ login makes a self-hosted host the default when gitlab.com has no login.
async function readGlabDefaultHost(binary: string): Promise<string | null> {
  try {
    const { stdout } = await readLocally(binary, ['config', 'get', 'host'], GLAB_LOCAL_READ_ENV)
    // glab lowercases a URL-form host but keeps a bare host as written; hosts keys match exactly by host[:port].
    const configured = stdout.trim()
    const withoutScheme = configured.replace(/^https?:\/\//i, '')
    const host = withoutScheme === configured ? configured : withoutScheme.toLowerCase()
    return host.split('/')[0] || null
  } catch {
    return null
  }
}

// Reads env, keyring and config for gitlab.com and glab's default host.
async function hasGlabStoredToken(binary: string): Promise<boolean> {
  const readToken = (host: string) =>
    hasStoredToken(binary, ['config', 'get', 'token', '--host', host], GLAB_LOCAL_READ_ENV)
  const [defaultHost, gitlabCom] = await Promise.all([
    readGlabDefaultHost(binary),
    readToken(DEFAULT_GITLAB_HOSTS[0])
  ])
  // Read the default host only after a clean gitlab.com miss; if that read hangs, preflight waits ~5s + 2s, inside the 15s remote budget.
  if (gitlabCom !== false || !defaultHost || defaultHost === DEFAULT_GITLAB_HOSTS[0]) {
    return gitlabCom ?? false
  }
  return (await readToken(defaultHost)) ?? false
}

function glabStatusReportsSignedOut(output: string): boolean {
  return isRejectedGlabToken(output) || /no token|not logged in/i.test(output)
}

function glabLogins(output: string): Omit<ProviderCliStatus, 'installed'> | null {
  return output.includes('Logged in')
    ? { authenticated: true, authenticatedHosts: parseGlabAuthenticatedHosts(output) }
    : null
}

// glab versions split auth status across stdout/stderr; inspect both.
export async function probeGlabAuthentication(
  probe: HostedCliAuthProbeTarget
): Promise<HostedCliAuthResult> {
  try {
    const { stdout, stderr } = await (probe.wslTarget
      ? execCommandInWslOrThrow(probe.wslTarget, `${quotePosixShell('glab')} auth status`)
      : execLocalPreflightCommandOrThrow(probe.binary ?? 'glab', ['auth', 'status'], {
          configuredProxy: true,
          terminationBarrier: true
        }))
    // glab 1.36 exits 0 with every host failing (`x No token provided`, a 401): only a login counts then.
    const output = `${stdout}\n${stderr}`
    return glabLogins(output) ?? !glabStatusReportsSignedOut(output)
  } catch (error) {
    rethrowWslRefusal(error)
    if (isTimeout(error)) {
      if (probe.wslTarget) {
        probe.onWslAuthTimeout?.()
        return false
      }
      // glab gets no previous answer; undecided reads as signed out.
      return hasGlabStoredToken(probe.binary ?? 'glab')
    }
    const stdout = (error as { stdout?: string }).stdout ?? ''
    const stderr = (error as { stderr?: string }).stderr ?? ''
    return glabLogins(`${stdout}\n${stderr}`) ?? false
  }
}

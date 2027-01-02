import type { GhPreflightAuth } from '#shared/github/accounts/gh-preflight-auth'
import type { WslPreflightTarget } from './preflight-wsl-agent-detection'
import { rethrowWslRefusal } from './preflight-wsl-stop-check'
import { execCommandInWslOrThrow, execLocalPreflightCommandOrThrow } from './preflight-command-exec'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { readMacOSKeychainLock } from '../macos-keychain/lock-state'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import {
  getGhRateLimitBlockedUntilMs,
  ghRateLimitScopeKey,
  isGhPrimaryRateLimitStderr,
  notifyGhPrimaryRateLimit,
  recordGhPrimaryRateLimit
} from '../git/command-runner/hosted-cli/gh-rate-limit-breaker'
import { GH_NOT_LOGGED_IN } from '../git/command-runner/hosted-cli/github-cli-host-fallback'
import { extractExecError } from '../git/command-runner/process-capture/exec-error'
import { noteRepositoryRateLimitSpend } from '../github/api/rate-limit'
import { DEFAULT_GITLAB_HOSTS } from '../gitlab/projects/project-ref-parser'
import { isRejectedGlabToken } from '../gitlab/requests/glab-error-classification'

export type HostedCliAuthProbeTarget = {
  wslTarget?: WslPreflightTarget | null
  binary?: string | null
  onWslAuthTimeout?: () => void
}

// A stored-token read takes ~0.1s; a short budget keeps a hung keyring inside the 15s remote preflight call.
const STORED_TOKEN_READ_TIMEOUT_MS = 2_000
// An inconclusive lock check must leave time for a local token read on the first preflight.
const GH_LOCK_CHECK_TIMEOUT_MS = 1_000
const LOCKED_GH_RETRY_BACKOFF_MS = 5 * 60_000

function isTimeout(error: unknown): boolean {
  return error instanceof Error && 'timedOut' in error && error.timedOut === true
}

type LocalReadOptions = { extraEnv?: Record<string, string>; timeoutMs?: number }

function readLocally(binary: string, args: string[], options: LocalReadOptions) {
  return execLocalPreflightCommandOrThrow(binary, args, {
    configuredProxy: true,
    terminationBarrier: true,
    timeoutMs: STORED_TOKEN_READ_TIMEOUT_MS,
    ...options
  })
}

// auth status checks online, so after its timeout ask for a locally stored token; the token is never kept or logged.
async function hasStoredToken(
  binary: string,
  args: string[],
  options: LocalReadOptions,
  unavailableValue?: string
): Promise<boolean | undefined> {
  try {
    const { stdout } = await readLocally(binary, args, options)
    const token = stdout.trim()
    return token === unavailableValue ? undefined : token !== ''
  } catch (error) {
    return !isTimeout(error) && GH_NOT_LOGGED_IN.test(extractExecError(error).stderr)
      ? false
      : undefined
  }
}

function keychainLockState(): ReturnType<typeof readMacOSKeychainLock> {
  return withTimeout(
    readMacOSKeychainLock(undefined, AbortSignal.timeout(GH_LOCK_CHECK_TIMEOUT_MS)),
    GH_LOCK_CHECK_TIMEOUT_MS,
    'timeout'
  )
}

const UNAVAILABLE_GH_TOKEN = 'orca:unavailable'

// Guard both commands against a Keychain lookup without overriding a launcher
// that supplies the higher-priority GH_TOKEN or GH_ENTERPRISE_TOKEN.
function missingGhTokenEnv(): Record<string, string> | undefined {
  const cloud = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  const enterprise = process.env.GH_ENTERPRISE_TOKEN || process.env.GITHUB_ENTERPRISE_TOKEN
  if (cloud && enterprise) {
    return undefined
  }
  return {
    ...(!cloud && { GITHUB_TOKEN: UNAVAILABLE_GH_TOKEN }),
    ...(!enterprise && { GITHUB_ENTERPRISE_TOKEN: UNAVAILABLE_GH_TOKEN })
  }
}

async function readGhToken(binary: string, hadLogin: boolean): Promise<boolean | undefined> {
  const deadline = performance.now() + STORED_TOKEN_READ_TIMEOUT_MS
  const missing = missingGhTokenEnv()
  const lock = missing ? await keychainLockState() : undefined
  const extraEnv = lock === 'locked' ? missing : undefined
  const timeoutMs = Math.ceil(deadline - performance.now())
  if (timeoutMs <= 0) {
    return undefined
  }
  const stored = await hasStoredToken(
    binary,
    ['auth', 'token'],
    { timeoutMs, extraEnv },
    extraEnv ? UNAVAILABLE_GH_TOKEN : undefined
  )
  // A guarded lookup cannot rule out a credential in the locked store.
  if (extraEnv) {
    return stored || undefined
  }
  // Defer setup only for a possible Keychain block or an earlier positive login.
  const mayBeLocked = process.platform === 'darwin' && missing && lock !== 'unlocked'
  return stored ?? (hadLogin || mayBeLocked ? undefined : false)
}

/** Preserve the optimistic fallback separately from a verified sign-in. */
export async function probeGhAuthentication(
  probe: HostedCliAuthProbeTarget,
  previous?: GhPreflightAuth
): Promise<
  | boolean
  | (GhPreflightAuth & { authRetryAt: number })
  | { authenticated: boolean; authUnconfirmed: true }
> {
  const previousAuthenticated = previous?.authenticated
  const ghHost = process.env.GH_HOST?.trim() || 'github.com'
  const wslDistro = probe.wslTarget?.distro
  const scope = probe.wslTarget
    ? wslDistro
      ? ghRateLimitScopeKey(`wsl:${wslDistro.toLowerCase()}`, ghHost)
      : null
    : ghRateLimitScopeKey('native', ghHost)
  // Neither a cached hold nor a new rate-limit response verifies the previous login.
  const rateLimited = (authRetryAt: number) => ({
    authenticated: previousAuthenticated ?? true,
    authRetryAt,
    ...(previous?.authUnconfirmed && { authUnconfirmed: true as const })
  })
  const blockedUntil = scope && getGhRateLimitBlockedUntilMs('core', Date.now(), scope)
  if (blockedUntil) {
    return rateLimited(blockedUntil)
  }
  const unconfirmed = {
    authenticated: previousAuthenticated ?? false,
    authUnconfirmed: true
  } as const
  const lockedRetry =
    !probe.wslTarget && previous?.authUnconfirmed && (await keychainLockState()) === 'locked'
  // Local auth must use the verified binary, bypassing dead PATH shims; WSL resolves inside its guest (#22975).
  const binary = probe.binary ?? 'gh'
  const launcherScope = ghRateLimitScopeKey(`locked-preflight:${binary}`, ghHost)
  try {
    if (probe.wslTarget) {
      await execCommandInWslOrThrow(probe.wslTarget, `${quotePosixShell('gh')} auth status`)
      return true
    }
    const options = { configuredProxy: true, terminationBarrier: true }
    if (lockedRetry) {
      const retryAt = getGhRateLimitBlockedUntilMs('core', Date.now(), launcherScope)
      if (retryAt) {
        return rateLimited(retryAt)
      }
      // auth status enumerates other accounts. Ask gh about its default host
      // only, and require an authenticated response before confirming a token.
      const extraEnv = missingGhTokenEnv()
      if (!(await hasStoredToken(binary, ['auth', 'token'], { extraEnv }, UNAVAILABLE_GH_TOKEN))) {
        return unconfirmed
      }
      // A launcher can override GH_HOST. Read only the host, without returning the login.
      const query =
        'select(.login != null) | "ok:" + ((.html_url // .url // "") | split("/")[2] // "")'
      const { stdout } = await execLocalPreflightCommandOrThrow(
        binary,
        ['api', 'user', '--jq', query],
        { ...options, extraEnv }
      )
      const result = stdout.trim()
      if (!result.startsWith('ok:')) {
        return unconfirmed
      }
      const host = result.slice(3).toLowerCase()
      if (host) {
        noteRepositoryRateLimitSpend(
          { host: host === 'api.github.com' ? 'github.com' : host },
          'core',
          1
        )
      }
      return true
    }
    await execLocalPreflightCommandOrThrow(binary, ['auth', 'status'], options)
    noteRepositoryRateLimitSpend({ host: ghHost }, 'core', 1)
    return true
  } catch (error) {
    rethrowWslRefusal(error)
    if (isTimeout(error)) {
      if (lockedRetry) {
        return unconfirmed
      }
      if (probe.wslTarget) {
        probe.onWslAuthTimeout?.()
        return false
      }
      // gh 2.17+; only an expiring token makes it call out, as auth status does.
      const stored = await readGhToken(binary, previousAuthenticated === true)
      return stored ?? unconfirmed
    }
    // Some nonzero auth results retain success markers; preserve compatibility with partial output.
    const stdout = (error as { stdout?: string }).stdout ?? ''
    const stderr = (error as { stderr?: string }).stderr ?? ''
    const output = `${stdout}\n${stderr}`
    if (scope && isGhPrimaryRateLimitStderr(output)) {
      if (lockedRetry) {
        const retryAt = Date.now() + LOCKED_GH_RETRY_BACKOFF_MS
        recordGhPrimaryRateLimit('core', retryAt, launcherScope)
        return rateLimited(retryAt)
      }
      notifyGhPrimaryRateLimit('core', scope)
      return rateLimited(
        getGhRateLimitBlockedUntilMs('core', Date.now(), scope) ?? Date.now() + 1000
      )
    }
    if (lockedRetry) {
      // An explicit rejection rules out the supplied token, but the store is still locked.
      return /\b(?:HTTP 401|bad credentials)\b/i.test(output)
        ? { authenticated: false, authUnconfirmed: true }
        : unconfirmed
    }
    return output.includes('Logged in') || output.includes('Active account: true')
  }
}

// Stops glab's update check and telemetry calling out during local reads.
const GLAB_LOCAL_READ_OPTIONS = {
  extraEnv: { GLAB_CHECK_UPDATE: 'false', GLAB_SEND_TELEMETRY: 'false' }
}

// glab 1.125+ login makes a self-hosted host the default when gitlab.com has no login.
async function readGlabDefaultHost(binary: string): Promise<string | null> {
  try {
    const { stdout } = await readLocally(binary, ['config', 'get', 'host'], GLAB_LOCAL_READ_OPTIONS)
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
    hasStoredToken(binary, ['config', 'get', 'token', '--host', host], GLAB_LOCAL_READ_OPTIONS)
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

// glab versions split auth status across stdout/stderr; inspect both.
export async function isGlabAuthenticated(probe: HostedCliAuthProbeTarget): Promise<boolean> {
  try {
    const { stdout, stderr } = await (probe.wslTarget
      ? execCommandInWslOrThrow(probe.wslTarget, `${quotePosixShell('glab')} auth status`)
      : execLocalPreflightCommandOrThrow(probe.binary ?? 'glab', ['auth', 'status'], {
          configuredProxy: true,
          terminationBarrier: true
        }))
    // glab 1.36 exits 0 with every host failing (`x No token provided`, a 401): only a login counts then.
    const output = `${stdout}\n${stderr}`
    return output.includes('Logged in') || !glabStatusReportsSignedOut(output)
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
    const output = `${stdout}\n${stderr}`
    return output.includes('Logged in')
  }
}

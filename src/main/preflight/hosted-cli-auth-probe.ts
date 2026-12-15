import type { WslPreflightTarget } from '../ipc/preflight/preflight-wsl-agent-detection'
import {
  execCommandInWslOrThrow,
  execLocalPreflightCommandOrThrow
} from '../ipc/preflight/preflight-command-exec'
import { ghTokenEnvVarForHost } from '../../shared/github/accounts/account-binding'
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
import { readMacOSKeychainLock } from '../macos-keychain/lock-state'
import { DEFAULT_GITLAB_HOSTS } from '../gitlab/projects/project-ref-parser'

export type HostedCliAuthProbeTarget = {
  wslTarget?: WslPreflightTarget | null
  binary?: string | null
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
  const ghHost = process.env.GH_HOST?.trim() || 'github.com'
  const wslDistro = probe.wslTarget?.distro
  const scope = probe.wslTarget
    ? wslDistro
      ? ghRateLimitScopeKey(`wsl:${wslDistro.toLowerCase()}`, ghHost)
      : null
    : ghRateLimitScopeKey('native', ghHost)
  if (scope && getGhRateLimitBlockedUntilMs('core', Date.now(), scope) !== null) {
    return previousAuthenticated ?? true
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
    if (isTimeout(error)) {
      if (probe.wslTarget) {
        return false
      }
      const env = process.env
      const hasEnvToken =
        ghTokenEnvVarForHost(ghHost) === 'GH_TOKEN'
          ? env.GH_TOKEN || env.GITHUB_TOKEN
          : env.GH_ENTERPRISE_TOKEN || env.GITHUB_ENTERPRISE_TOKEN
      // Retrying a blocked keychain read can immediately open a second macOS unlock dialog.
      if (!hasEnvToken && (await readMacOSKeychainLock()) === 'locked') {
        return previousAuthenticated ?? false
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
      return previousAuthenticated ?? true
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

// glab versions split auth status across stdout/stderr; inspect both.
export async function isGlabAuthenticated(probe: HostedCliAuthProbeTarget): Promise<boolean> {
  try {
    await (probe.wslTarget
      ? execCommandInWslOrThrow(probe.wslTarget, `${quotePosixShell('glab')} auth status`)
      : execLocalPreflightCommandOrThrow(probe.binary ?? 'glab', ['auth', 'status'], {
          configuredProxy: true,
          terminationBarrier: true
        }))
    return true
  } catch (error) {
    if (isTimeout(error)) {
      if (probe.wslTarget) {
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

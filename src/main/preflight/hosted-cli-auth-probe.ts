import type { WslPreflightTarget } from '../ipc/preflight/preflight-wsl-agent-detection'
import {
  execCommandInWslOrThrow,
  execLocalPreflightCommandOrThrow
} from '../ipc/preflight/preflight-command-exec'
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

export type HostedCliAuthProbeTarget = {
  wslTarget?: WslPreflightTarget | null
  binary?: string | null
}

// A stored-token read takes ~0.1s; a short budget keeps a hung keyring inside the 15s remote preflight call.
const STORED_TOKEN_READ_TIMEOUT_MS = 2_000

function isTimeout(error: unknown): boolean {
  return error instanceof Error && 'timedOut' in error && error.timedOut === true
}

// auth status checks online, so after its timeout ask for a locally stored token; the token is never kept or logged.
async function hasStoredToken(
  binary: string,
  args: string[],
  extraEnv?: Record<string, string>
): Promise<boolean | undefined> {
  try {
    const { stdout } = await execLocalPreflightCommandOrThrow(binary, args, {
      configuredProxy: true,
      terminationBarrier: true,
      timeoutMs: STORED_TOKEN_READ_TIMEOUT_MS,
      extraEnv
    })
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
      // Reads env, keyring and config; the env stops glab's update check and telemetry calling out.
      // glab gets no previous answer; undecided reads as signed out.
      const stored = await hasStoredToken(
        probe.binary ?? 'glab',
        ['config', 'get', 'token', '--host', DEFAULT_GITLAB_HOSTS[0]],
        { GLAB_CHECK_UPDATE: 'false', GLAB_SEND_TELEMETRY: 'false' }
      )
      return stored ?? false
    }
    const stdout = (error as { stdout?: string }).stdout ?? ''
    const stderr = (error as { stderr?: string }).stderr ?? ''
    const output = `${stdout}\n${stderr}`
    return output.includes('Logged in')
  }
}

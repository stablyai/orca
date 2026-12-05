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
import { noteRepositoryRateLimitSpend } from '../github/api/rate-limit'

export type HostedCliAuthProbeTarget = {
  wslTarget?: WslPreflightTarget | null
  binary?: string | null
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
    if (error instanceof Error && 'timedOut' in error && error.timedOut === true) {
      return false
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
    if (error instanceof Error && 'timedOut' in error && error.timedOut === true) {
      return false
    }
    const stdout = (error as { stdout?: string }).stdout ?? ''
    const stderr = (error as { stderr?: string }).stderr ?? ''
    const output = `${stdout}\n${stderr}`
    return output.includes('Logged in')
  }
}

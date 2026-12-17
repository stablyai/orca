import { homedir } from 'node:os'
import { join } from 'node:path'
import type { WslPreflightTarget } from '../ipc/preflight/preflight-wsl-agent-detection'
import {
  execCommandInWslOrThrow,
  execLocalPreflightCommandOrThrow
} from '../ipc/preflight/preflight-command-exec'
import { ghTokenEnvVarForHost } from '../../shared/github/accounts/account-binding'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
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
  ghVersion?: string
}

// A stored-token read takes ~0.1s; a short budget keeps a hung keyring inside the 15s remote preflight call.
const STORED_TOKEN_READ_TIMEOUT_MS = 2_000
// An inconclusive lock check must leave time for a local token read on the first preflight.
const GH_LOCK_CHECK_TIMEOUT_MS = 1_000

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
  options: LocalReadOptions
): Promise<boolean | undefined> {
  try {
    const { stdout } = await readLocally(binary, args, options)
    return stdout.trim() !== ''
  } catch (error) {
    return !isTimeout(error) && GH_NOT_LOGGED_IN.test(extractExecError(error).stderr)
      ? false
      : undefined
  }
}

// go-gh uses the sole configured host, otherwise github.com. Only inspect top-level keys.
async function configuredGhHost(): Promise<string | null> {
  const { GH_CONFIG_DIR, XDG_CONFIG_HOME } = process.env
  const dir = GH_CONFIG_DIR || join(XDG_CONFIG_HOME || join(homedir(), '.config'), 'gh')
  try {
    const { handle, stats } = await openLocalRegularFile(join(dir, 'hosts.yml'))
    const bytes = await readLocalFileBounded(handle, 256 * 1024, stats.size).finally(() =>
      handle.close()
    )
    const { isMap, isScalar, parseDocument } = await import('yaml')
    const { contents, errors } = parseDocument(bytes.toString('utf8'), { prettyErrors: false })
    if (errors.length || (contents && !isMap(contents))) {
      return null
    }
    if (!contents || contents.items.length !== 1) {
      return 'github.com'
    }
    const { key } = contents.items[0]
    return isScalar(key) && typeof key.value === 'string' ? key.value : null
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
      ? 'github.com'
      : null
  }
}

async function shouldSkipGhTokenRead(ghVersion?: string): Promise<boolean> {
  const env = process.env
  const cloud = Boolean(env.GH_TOKEN || env.GITHUB_TOKEN)
  const enterprise = Boolean(env.GH_ENTERPRISE_TOKEN || env.GITHUB_ENTERPRISE_TOKEN)
  const matches = (host: string) => {
    // go-gh normalizes subdomains of github.com and github.localhost before selecting a token.
    const normalized = host.toLowerCase().replace(/^.+\.(github\.(?:com|localhost))$/, '$1')
    // gh 2.45.0 adopted go-gh 2.6.0, which switched *.ghe.com to cloud tokens.
    if (normalized.endsWith('.ghe.com')) {
      if (!ghVersion) {
        return false
      }
      const [major, minor] = ghVersion.split('.').map(Number)
      return major > 2 || (major === 2 && minor >= 45) ? cloud : enterprise
    }
    return ghTokenEnvVarForHost(normalized) === 'GH_TOKEN' ? cloud : enterprise
  }
  if ((cloud && enterprise) || (env.GH_HOST && matches(env.GH_HOST))) {
    return false
  }
  const lock = await withTimeout(
    readMacOSKeychainLock(undefined, AbortSignal.timeout(GH_LOCK_CHECK_TIMEOUT_MS)),
    GH_LOCK_CHECK_TIMEOUT_MS,
    'timeout'
  )
  if (lock !== 'locked') {
    return false
  }
  if (env.GH_HOST || (!cloud && !enterprise)) {
    return true
  }
  const host = await configuredGhHost()
  return !host || !matches(host)
}

// Local auth must use the verified binary, bypassing dead PATH shims; WSL resolves inside its guest (#22975).
export async function isGhAuthenticated(
  probe: HostedCliAuthProbeTarget,
  previousAuthenticated?: boolean,
  onInconclusive?: () => void
): Promise<boolean> {
  // Neither a rate-limit hold nor a blocked token read confirms a cached login.
  const inconclusive = (defaultAuthenticated: boolean): boolean => {
    onInconclusive?.()
    return previousAuthenticated ?? defaultAuthenticated
  }
  const ghHost = process.env.GH_HOST?.trim() || 'github.com'
  const wslDistro = probe.wslTarget?.distro
  const scope = probe.wslTarget
    ? wslDistro
      ? ghRateLimitScopeKey(`wsl:${wslDistro.toLowerCase()}`, ghHost)
      : null
    : ghRateLimitScopeKey('native', ghHost)
  if (scope && getGhRateLimitBlockedUntilMs('core', Date.now(), scope) !== null) {
    return inconclusive(true)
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
      // Version and status can each take 5s of the remote caller's 15s. Charge the lock
      // and hosts.yml checks to the existing token budget so a slow probe can't add 3s.
      const deadline = performance.now() + STORED_TOKEN_READ_TIMEOUT_MS
      const skip = await withTimeout(
        shouldSkipGhTokenRead(probe.ghVersion),
        STORED_TOKEN_READ_TIMEOUT_MS,
        true
      )
      const timeoutMs = Math.ceil(deadline - performance.now())
      // Retrying a blocked keychain read can immediately open a second macOS unlock dialog.
      const stored =
        skip || timeoutMs <= 0
          ? undefined
          : await hasStoredToken(probe.binary ?? 'gh', ['auth', 'token'], { timeoutMs })
      return stored ?? inconclusive(false)
    }
    // Some nonzero auth results retain success markers; preserve compatibility with partial output.
    const stdout = (error as { stdout?: string }).stdout ?? ''
    const stderr = (error as { stderr?: string }).stderr ?? ''
    const output = `${stdout}\n${stderr}`
    if (scope && isGhPrimaryRateLimitStderr(output)) {
      notifyGhPrimaryRateLimit('core', scope)
      return inconclusive(true)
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

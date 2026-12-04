import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  agyCredentialPresence,
  type AgyCredentialPresence
} from '../../../antigravity/agy-credential-presence'
import type { WslResult, WslSpec } from '../../../wsl/execution/wsl-runner'
import { agySharesHostCredentialInputs } from '../../../antigravity/agy-launch-credential-authority'
import { envValue } from '../../../antigravity/antigravity-chat-credential'
import { isAgySignInSelector } from '../../../antigravity/antigravity-agy-orca-home-environment'

export const ANTIGRAVITY_SIGNED_OUT_REASON =
  'Antigravity usage is not available. Sign in with `agy` to report this account’s quota.'

export const ANTIGRAVITY_CANCELLED_REASON = 'Antigravity usage refresh was cancelled.'

const LOCKED_KEYRING_REASON =
  'Antigravity usage is not available while the system keyring is locked. Unlock it, then refresh usage.'

const MISSING_KEYRING_TOOL_REASON =
  'Antigravity usage is not available on Linux without `secret-tool`. Install `libsecret-tools` (or your distribution’s equivalent), then refresh usage.'

// At least 8s so wsl-runner gives the login-env probe its full 4s budget (matching `agy -p /usage`).
const WSL_CREDENTIAL_CHECK_TIMEOUT_MS = 8_000

// agy inside WSL always uses its file store; verify the token file exists before spawning `agy -p /usage`.
const WSL_CREDENTIAL_CHECK_SCRIPT =
  'test -e "$HOME/.gemini/antigravity-cli/antigravity-oauth-token"'

export type AntigravityCredentialPresenceCheck = (options: {
  homePath: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  signal?: AbortSignal
}) => Promise<AgyCredentialPresence>

export type WslAntigravityRunner = (spec: WslSpec) => Promise<WslResult>

/** Probes on another credential authority can still supply display usage. */
export function ownsAntigravityQuotaCredential(
  env: NodeJS.ProcessEnv,
  homePath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (
    Object.entries(env).some(
      ([key, value]) =>
        value?.trim() &&
        (isAgySignInSelector(key, platform) ||
          (platform === 'win32' ? key.toUpperCase() : key).startsWith('AGY_ACP_'))
    ) ||
    [
      'AGY_TOKEN',
      'GEMINI_API_KEY',
      'GOOGLE_API_KEY',
      'GOOGLE_APPLICATION_CREDENTIALS',
      'GOOGLE_GEMINI_BASE_URL',
      'GOOGLE_GENAI_USE_VERTEXAI'
    ].some((key) => envValue(env, key, platform)?.trim())
  ) {
    return false
  }
  try {
    return agySharesHostCredentialInputs(env, homePath, platform)
  } catch {
    return false
  }
}

export function antigravityUsageUnavailable(
  message: string,
  failureKind: UsageRateLimitFailureKind,
  now: number
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: now,
    error: message,
    // Report absent CLI/signed-out account as actionable unavailable guidance, not recurring refresh error (#7809,#14227).
    status: 'unavailable',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], failureKind }
  }
}

export function antigravityUsageFailed(
  message: string,
  failureKind: UsageRateLimitFailureKind,
  now: number
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: now,
    error: message,
    status: 'error',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], failureKind }
  }
}

export function antigravityUsageCancelled(now: number): ProviderRateLimits {
  return antigravityUsageUnavailable(ANTIGRAVITY_CANCELLED_REASON, 'usage-unavailable', now)
}

export function antigravityUsageTimedOut(now: number): ProviderRateLimits {
  return antigravityUsageFailed(
    'Antigravity usage is not available. The Antigravity CLI did not answer in time.',
    'usage-unavailable',
    now
  )
}

export function antigravityUsageSignInHold(retryAtMs: number, now: number): ProviderRateLimits {
  return {
    ...antigravityUsageUnavailable(
      'Antigravity usage is not available. Sign in with `agy`, then refresh usage.',
      'missing-credentials',
      now
    ),
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      failureKind: 'missing-credentials',
      retryAtMs
    }
  }
}

/** Check stored host credentials non-interactively so signed-out hosts never launch browser OAuth or keyring prompts. */
export async function checkHostAntigravityUsageCredentials(options: {
  homePath: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  checkCredentialPresence?: AntigravityCredentialPresenceCheck
  signal?: AbortSignal
  now: () => number
}): Promise<ProviderRateLimits | null> {
  if (options.signal?.aborted) {
    return antigravityUsageCancelled(options.now())
  }
  const checkPresence =
    options.checkCredentialPresence ??
    (({ homePath, env, signal }) =>
      agyCredentialPresence(homePath, {
        env,
        trustKeyringFallbackMarker: false,
        requireConfirmedCredentials: true,
        signal
      }))
  let presence: AgyCredentialPresence
  try {
    presence = await checkPresence({
      homePath: options.homePath,
      env: options.env,
      platform: options.platform,
      signal: options.signal
    })
  } catch (error) {
    if (options.signal?.aborted) {
      return antigravityUsageCancelled(options.now())
    }
    throw error
  }
  if (options.signal?.aborted) {
    return antigravityUsageCancelled(options.now())
  }
  if (presence === 'absent') {
    return antigravityUsageUnavailable(
      ANTIGRAVITY_SIGNED_OUT_REASON,
      'missing-credentials',
      options.now()
    )
  }
  if (presence === 'keyring-tool-missing') {
    return antigravityUsageUnavailable(
      MISSING_KEYRING_TOOL_REASON,
      'keychain-unavailable',
      options.now()
    )
  }
  if (presence === 'locked') {
    return antigravityUsageUnavailable(LOCKED_KEYRING_REASON, 'keychain-unavailable', options.now())
  }
  return null
}

/** Verify a running WSL distro has stored agy credentials before spawning `agy -p /usage`. */
export async function checkWslAntigravityUsageCredentials(options: {
  distro: string
  wslLabel: string
  runWsl: WslAntigravityRunner
  signal?: AbortSignal
  now: () => number
}): Promise<ProviderRateLimits | null> {
  const check = await options.runWsl({
    distro: options.distro,
    // Match `agy` invocations (`loginPath: 'preferred'`) so `$HOME` uses the same guest login environment.
    loginPath: 'preferred',
    script: WSL_CREDENTIAL_CHECK_SCRIPT,
    timeoutMs: WSL_CREDENTIAL_CHECK_TIMEOUT_MS,
    maxOutputBytes: 4096,
    signal: options.signal
  })
  if (options.signal?.aborted) {
    return antigravityUsageCancelled(options.now())
  }
  if (check.timedOut) {
    return antigravityUsageTimedOut(options.now())
  }
  // Fail closed when the login environment could not be resolved so default `$HOME` never mismatches `agy`'s login `$HOME`.
  if (!check.environmentResolved) {
    return antigravityUsageFailed(
      `Antigravity usage is not available. The login environment in ${options.wslLabel} could not be read. Try refreshing again.`,
      'cli-unavailable',
      options.now()
    )
  }
  if (check.code === 1) {
    return antigravityUsageUnavailable(
      ANTIGRAVITY_SIGNED_OUT_REASON,
      'missing-credentials',
      options.now()
    )
  }
  if (check.code !== 0) {
    return antigravityUsageFailed(
      `Antigravity usage is not available. Could not check \`agy\` credentials in ${options.wslLabel}.`,
      'cli-unavailable',
      options.now()
    )
  }
  return null
}

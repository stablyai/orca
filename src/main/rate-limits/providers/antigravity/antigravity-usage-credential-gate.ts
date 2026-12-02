import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  agyCredentialPresence,
  type AgyCredentialPresence
} from '../../../antigravity/agy-credential-presence'
import type { WslResult, WslSpec } from '../../../wsl/execution/wsl-runner'
import { ANTIGRAVITY_VERSION_TIMEOUT_MS } from './antigravity-usage-command'

export const ANTIGRAVITY_SIGNED_OUT_REASON =
  'Antigravity usage is not available. Sign in with `agy` to report this account’s quota.'

const LOCKED_KEYRING_REASON =
  'Antigravity usage is not available while the system keyring is locked. Unlock it, then refresh usage.'

// agy inside WSL always uses its file store; verify the token file exists before spawning `agy -p /usage`.
const WSL_CREDENTIAL_CHECK_SCRIPT =
  'test -e "$HOME/.gemini/antigravity-cli/antigravity-oauth-token"'

export type AntigravityCredentialPresenceCheck = (options: {
  homePath: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
}) => Promise<AgyCredentialPresence>

export type WslAntigravityRunner = (spec: WslSpec) => Promise<WslResult>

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

/** Check stored host credentials non-interactively so signed-out hosts never launch browser OAuth or keyring prompts. */
export async function checkHostAntigravityUsageCredentials(options: {
  homePath: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  checkCredentialPresence?: AntigravityCredentialPresenceCheck
  now: () => number
}): Promise<ProviderRateLimits | null> {
  const checkPresence =
    options.checkCredentialPresence ??
    (({ homePath, env }) =>
      agyCredentialPresence(homePath, {
        env,
        trustKeyringFallbackMarker: false,
        requireConfirmedCredentials: true
      }))
  const presence = await checkPresence({
    homePath: options.homePath,
    env: options.env,
    platform: options.platform
  })
  if (presence === 'absent') {
    return antigravityUsageUnavailable(
      ANTIGRAVITY_SIGNED_OUT_REASON,
      'missing-credentials',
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
    loginPath: 'none',
    script: WSL_CREDENTIAL_CHECK_SCRIPT,
    timeoutMs: ANTIGRAVITY_VERSION_TIMEOUT_MS,
    maxOutputBytes: 4096,
    signal: options.signal
  })
  if (options.signal?.aborted) {
    return antigravityUsageUnavailable(
      'Antigravity usage refresh was cancelled.',
      'usage-unavailable',
      options.now()
    )
  }
  if (check.timedOut) {
    return antigravityUsageFailed(
      'Antigravity usage is not available. The Antigravity CLI did not answer in time.',
      'usage-unavailable',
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

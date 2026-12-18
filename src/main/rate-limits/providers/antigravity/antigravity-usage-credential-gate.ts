import { hasReachedAppVersion } from '../../../../shared/app-lifecycle/identity/app-version'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  agyCredentialPresence,
  type AgyCredentialPresence
} from '../../../antigravity/agy-credential-presence'
import {
  resolveActiveAntigravitySlot,
  type AntigravityActiveSlot,
  type AntigravityCredentialSlot
} from '../../../antigravity/native-credential-slot'
import { antigravityUsesFileStoreAsync } from '../../../antigravity/native-file-credentials'
import type { WslResult, WslSpec } from '../../../wsl/execution/wsl-runner'
import {
  ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION,
  antigravityUsageVersionGateError
} from './antigravity-usage-command'

export const ANTIGRAVITY_SIGNED_OUT_REASON =
  'Antigravity usage is not available. Sign in with `agy` to report this account’s quota.'

export const ANTIGRAVITY_CANCELLED_REASON = 'Antigravity usage refresh was cancelled.'

const LOCKED_KEYRING_REASON =
  'Antigravity usage is not available while the system keyring is locked. Unlock it, then refresh usage.'

const MISSING_KEYRING_TOOL_REASON =
  'Antigravity usage is not available on Linux without `secret-tool`. Install `libsecret-tools` (or your distribution’s equivalent), then refresh usage.'

// At least 8s so wsl-runner gives the login-env probe its full 4s budget (matching `agy -p /usage`).
const WSL_CREDENTIAL_CHECK_TIMEOUT_MS = 8_000

// agy inside WSL always uses its file store; verify the token file its unified session flag selects
// exists before spawning agy's usage probe.
const WSL_CREDENTIAL_CHECK_SCRIPT = [
  'cli="$HOME/.gemini/antigravity-cli"',
  'u=${AGY_UNIFIED_LOGIN:-}',
  'u=${u#"${u%%[![:space:]]*}"}',
  'u=${u%"${u##*[![:space:]]}"}',
  'case "$u" in \'\'|1|[Tt][Rr][Uu][Ee]|[Oo][Nn]) unified=1 ;; *) unified=0 ;; esac',
  'if [ "$unified" = 1 ] && [ -e "$cli/antigravity-oauth-token-unified-session" ]; then test -e "$cli/antigravity-oauth-token-unified" && printf unified; else test -e "$cli/antigravity-oauth-token" && printf legacy; fi'
].join('\n')

export type AntigravityCredentialPresenceCheck = (options: {
  homePath: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  signal?: AbortSignal
}) => Promise<AgyCredentialPresence>

export type AntigravityActiveSlotResolver = (options: {
  homePath: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
}) => Promise<AntigravityActiveSlot>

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

export function wslLoginEnvUnavailable(wslLabel: string, now: number): ProviderRateLimits {
  return antigravityUsageFailed(
    `Antigravity usage is not available. The login environment in ${wslLabel} could not be read. Try refreshing again.`,
    'cli-unavailable',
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

export type HostAntigravitySlotCheckOptions = {
  homePath: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  checkCredentialPresence?: AntigravityCredentialPresenceCheck
  resolveActiveSlot?: AntigravityActiveSlotResolver
  onSlot?: (slot: AntigravityCredentialSlot) => void
  signal?: AbortSignal
  now: () => number
}

export async function resolveHostAntigravityActiveSlot(
  options: HostAntigravitySlotCheckOptions
): Promise<ProviderRateLimits | null> {
  const resolveSlot =
    options.resolveActiveSlot ??
    (options.checkCredentialPresence
      ? null
      : async ({ homePath, env, platform }: Parameters<AntigravityActiveSlotResolver>[0]) =>
          resolveActiveAntigravitySlot({
            userHome: homePath,
            keyringBypassed: await antigravityUsesFileStoreAsync(env, platform),
            env,
            platform
          }))
  if (resolveSlot) {
    const slot = await resolveSlot({
      homePath: options.homePath,
      env: options.env,
      platform: options.platform
    })
    if (options.signal?.aborted) {
      return antigravityUsageCancelled(options.now())
    }
    if (slot === 'unreadable') {
      return antigravityUsageUnavailable(
        LOCKED_KEYRING_REASON,
        'keychain-unavailable',
        options.now()
      )
    }
    options.onSlot?.(slot)
  }
  return null
}

/** Check stored host credentials non-interactively so signed-out hosts never launch browser OAuth or keyring prompts. */
export async function checkHostAntigravityUsageCredentials(
  options: HostAntigravitySlotCheckOptions
): Promise<ProviderRateLimits | null> {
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
  return resolveHostAntigravityActiveSlot(options)
}

export function gateAntigravityUsageVersion(
  detectedVersion: string | null,
  supportedVersion: string | null,
  activeSlot: AntigravityCredentialSlot,
  now: number
): ProviderRateLimits | null {
  const versionError = antigravityUsageVersionGateError(
    detectedVersion,
    supportedVersion,
    activeSlot
  )
  return versionError || supportedVersion === null
    ? antigravityUsageUnavailable(versionError ?? '', 'usage-unavailable', now)
    : null
}

export async function recheckAntigravitySlotForVersion(options: {
  detectedVersion: string | null
  supportedVersion: string
  recheckSlot: () => Promise<ProviderRateLimits | null>
  getActiveSlot: () => AntigravityCredentialSlot
  now: () => number
}): Promise<ProviderRateLimits | null> {
  if (hasReachedAppVersion(options.supportedVersion, ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION)) {
    return null
  }
  const blocked = await options.recheckSlot()
  if (blocked) {
    return blocked
  }
  return gateAntigravityUsageVersion(
    options.detectedVersion,
    options.supportedVersion,
    options.getActiveSlot(),
    options.now()
  )
}

/** Verify a running WSL distro has stored agy credentials before spawning `agy -p /usage`. */
export async function checkWslAntigravityUsageCredentials(options: {
  distro: string
  wslLabel: string
  runWsl: WslAntigravityRunner
  onSlot?: (slot: AntigravityCredentialSlot) => void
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
    return wslLoginEnvUnavailable(options.wslLabel, options.now())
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
  options.onSlot?.(check.stdout.trim() === 'unified' ? 'unified' : 'legacy')
  return null
}

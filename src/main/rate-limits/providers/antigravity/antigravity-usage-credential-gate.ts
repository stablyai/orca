import { hasReachedAppVersion } from '../../../../shared/app-lifecycle/identity/app-version'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  agyCredentialPresence,
  type AgyCredentialPresence
} from '../../../antigravity/login/agy-credential-presence'
import {
  resolveActiveAntigravitySlot,
  type AntigravityActiveSlot,
  type AntigravityCredentialSlot,
  type AntigravitySlotLocation
} from '../../../antigravity/credentials/native-credential-slot'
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

const KEYRING_PROBE_TIMED_OUT_REASON =
  'Antigravity usage could not check the system keyring in time. Try refreshing usage again.'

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
  onSlot?: (slot: AntigravityCredentialSlot, keyringBypassed: boolean) => void
  signal?: AbortSignal
}) => Promise<AgyCredentialPresence>

export type WslAntigravityRunner = (spec: WslSpec) => Promise<WslResult>

export type BeforeAntigravityUsageResult =
  | boolean
  | void
  | { proceed: boolean; activeSlot?: AntigravityCredentialSlot }

export type HostAntigravitySlotLocation = AntigravitySlotLocation & {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
}

export function gateAntigravityUsageVersion(
  detectedVersion: string | null,
  activeSlot: AntigravityCredentialSlot,
  now: number
): { ok: true; version: string } | { ok: false; limits: ProviderRateLimits } {
  if (detectedVersion === null) {
    return {
      ok: false,
      limits: antigravityUsageUnavailable(
        antigravityUsageVersionGateError(null, activeSlot),
        'usage-unavailable',
        now
      )
    }
  }
  const versionError = antigravityUsageVersionGateError(detectedVersion, activeSlot)
  if (versionError !== null) {
    return {
      ok: false,
      limits: antigravityUsageUnavailable(versionError, 'usage-unavailable', now)
    }
  }
  return { ok: true, version: detectedVersion }
}

/** Validates the post-`beforeUsage` slot for `agy < 1.5.30` without adding extra WSL subprocesses. */
export async function checkAntigravityBeforeUsageGate(options: {
  beforeResult: BeforeAntigravityUsageResult
  detectedVersion: string
  hostSlotLocation: HostAntigravitySlotLocation | null
  signal?: AbortSignal
  now: () => number
}): Promise<ProviderRateLimits | null> {
  const { beforeResult, detectedVersion, hostSlotLocation, signal, now } = options
  const beforeObject = beforeResult && typeof beforeResult === 'object' ? beforeResult : null
  const proceed = beforeObject ? beforeObject.proceed : beforeResult
  if (proceed === false || signal?.aborted) {
    return antigravityUsageCancelled(now())
  }
  if (hasReachedAppVersion(detectedVersion, ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION)) {
    return null
  }
  // On host, re-statting the flag is authoritative and cheap; WSL reuses the login `beforeUsage` just read.
  let recheckedSlot: AntigravityActiveSlot | undefined
  if (hostSlotLocation) {
    recheckedSlot = await resolveActiveAntigravitySlot(hostSlotLocation)
    if (signal?.aborted) {
      return antigravityUsageCancelled(now())
    }
  } else {
    recheckedSlot = beforeObject?.activeSlot
  }
  if (recheckedSlot === 'unreadable') {
    return antigravityKeyringLocked(now())
  }
  if (!recheckedSlot) {
    return null
  }
  const gated = gateAntigravityUsageVersion(detectedVersion, recheckedSlot, now())
  return gated.ok ? null : gated.limits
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

export function antigravityKeyringLocked(now: number): ProviderRateLimits {
  return antigravityUsageUnavailable(LOCKED_KEYRING_REASON, 'keychain-unavailable', now)
}

export function antigravityKeyringProbeTimedOut(now: number): ProviderRateLimits {
  return antigravityUsageFailed(KEYRING_PROBE_TIMED_OUT_REASON, 'keychain-unavailable', now)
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

/** Check stored host credentials non-interactively so signed-out hosts never launch browser OAuth or keyring prompts. */
export async function checkHostAntigravityUsageCredentials(options: {
  homePath: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  checkCredentialPresence?: AntigravityCredentialPresenceCheck
  onSlot?: (slot: AntigravityCredentialSlot, keyringBypassed: boolean) => void
  signal?: AbortSignal
  now: () => number
}): Promise<ProviderRateLimits | null> {
  if (options.signal?.aborted) {
    return antigravityUsageCancelled(options.now())
  }
  const checkPresence =
    options.checkCredentialPresence ??
    (({ homePath, env, onSlot, signal }) =>
      agyCredentialPresence(homePath, {
        env,
        trustKeyringFallbackMarker: false,
        requireConfirmedCredentials: true,
        allowDelayedMacOSUnlock: true,
        onSlot,
        signal
      }))
  let presence: AgyCredentialPresence
  try {
    presence = await checkPresence({
      homePath: options.homePath,
      env: options.env,
      platform: options.platform,
      onSlot: options.onSlot,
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
  if (presence === 'timeout') {
    return antigravityKeyringProbeTimedOut(options.now())
  }
  if (presence === 'locked') {
    return antigravityKeyringLocked(options.now())
  }
  return null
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

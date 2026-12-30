import { privateAntigravityAccountsEnabled } from '../../../antigravity/accounts/agy-account-selection'
import { TUI_AGENT_CONFIG } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { parseAntigravityCliVersion } from '../../../antigravity/antigravity-cli-version'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../../../lib/background-probe-no-install-env'
import type { AntigravityCredentialSlot } from '../../../antigravity/credentials/native-credential-slot'

// agy 1.5.22+ `usage` uses silent auth only; print mode can fall back to browser OAuth (#65208).
const MIN_USAGE_SUBCOMMAND_VERSION = '1.5.22'

export const ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS: readonly string[] = [
  'usage',
  '--output-format',
  'json'
]

// Fallback for agy 1.1.11..1.5.21 before `agy usage` existed: only agy can authenticate
// daily-cloudcode-pa using its OS-keyring Google credential. agy 1.2.11 verified zero
// quota/tokens/turns and empty conversation_id; /usage and /quota resolve identically, but help lists /usage.
export const ANTIGRAVITY_USAGE_ARGS: readonly string[] = [
  '-p',
  '/usage',
  '--output-format',
  'json',
  // Set agy’s own deadline too so a hung command can print diagnostics before process timeout kills it mid-write.
  '--print-timeout',
  '20s'
  // Never add --disable-slash-commands: agy 1.2.11 then sends /usage as a billed prompt and may answer 429 instead of quota.
]

export function antigravityUsageArgsForVersion(version: string): readonly string[] {
  return hasReachedAppVersion(version, MIN_USAGE_SUBCOMMAND_VERSION)
    ? ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS
    : ANTIGRAVITY_USAGE_ARGS
}

// Warm macOS reads take 2.1–2.6s; allow cold binary self-check too. Fetch has its own promise, so slow reads do not block cycle.
export const ANTIGRAVITY_USAGE_TIMEOUT_MS = 30_000

// Disable background updater to avoid Windows console/focus theft (#27390) and CLI updates during quota probes; agy 1.4.2 requires true, not 1.
export const ANTIGRAVITY_PROBE_ENV = {
  AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
  ...BACKGROUND_PROBE_NO_INSTALL_ENV
} as const

// Before agy 1.1.11, `/usage` in print mode spends a model turn (agy's bundled changelog).
export const ANTIGRAVITY_MIN_USAGE_VERSION = '1.1.11'

// agy 1.5.30 introduced unified sign-in and its separate login slot.
export const ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION = '1.5.30'

// Version probe spends no quota and starts no conversation.
export const ANTIGRAVITY_VERSION_ARGS: readonly string[] = ['--version']

// Bound version probe so wedged CLI cannot stall every quota cycle.
export const ANTIGRAVITY_VERSION_TIMEOUT_MS = 5_000

// Each interactive sign-in read opens a browser (#26484); only a refresh or native credential change lifts this hold.
export const ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS = Number.MAX_SAFE_INTEGER

/** Cap on captured output; the envelope is a single JSON line well under a kilobyte. */
export const ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES = 512 * 1024

/** Origins agy /usage queries (quota + OAuth token refresh) for OS/PAC system proxy lookup. */
export const ANTIGRAVITY_USAGE_PROXY_PROBE_URLS: readonly string[] = [
  'https://daily-cloudcode-pa.googleapis.com/',
  'https://oauth2.googleapis.com/'
]

// Use same Antigravity binary name as command detection.
export function antigravityCommandName(): string {
  return TUI_AGENT_CONFIG.antigravity.detectCmd
}

// Earlier macOS versions could still read the active Keychain login in a private home (#68348).
export const MAC_PRIVATE_USAGE_MINIMUM = '1.6.5'

export function supportsInactiveAntigravityUsageOnPlatform(
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform !== 'win32' && (platform !== 'darwin' || privateAntigravityAccountsEnabled())
}

export function parseAntigravityVersionOutput(run: {
  code: number | null
  signal?: string | null
  stdout: string
  stderr: string
  timedOut: boolean
}): string | null {
  return run.code === 0 && !run.timedOut && !run.signal
    ? parseAntigravityCliVersion(run.stdout, run.stderr)
    : null
}

export function antigravityUsageVersionGateError(
  detectedVersion: null,
  activeSlot: AntigravityCredentialSlot
): string
export function antigravityUsageVersionGateError(
  detectedVersion: string | null,
  activeSlot: AntigravityCredentialSlot
): string | null
export function antigravityUsageVersionGateError(
  detectedVersion: string | null,
  activeSlot: AntigravityCredentialSlot
): string | null {
  const minVersion =
    activeSlot === 'unified'
      ? ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION
      : ANTIGRAVITY_MIN_USAGE_VERSION
  if (detectedVersion === null) {
    return `Antigravity usage is unavailable because the agy CLI version could not be read. Update agy to ${minVersion} or newer.`
  }
  if (!hasReachedAppVersion(detectedVersion, minVersion)) {
    return activeSlot === 'unified'
      ? `Antigravity usage needs agy ${minVersion} or newer for the active unified session (found ${detectedVersion}). Run \`agy update\` to show accurate quota.`
      : `Antigravity usage needs agy ${minVersion} or newer (found ${detectedVersion}). Update the agy CLI to show quota in the status bar.`
  }
  return null
}

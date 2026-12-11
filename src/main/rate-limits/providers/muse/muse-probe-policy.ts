import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  isMuseQuotaReadingStale,
  normalizeMuseQuotaProbeSettings,
  type MuseQuotaProbeSettings
} from '../../../../shared/agent-usage/rate-limits/muse-quota-probe-settings'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

export type MuseProbeAccountRecord = {
  inFlightUntilMs: number | null
  lastProbeStartedAtMs: number | null
  lastProbeCompletedAtMs: number | null
  lastProbeSucceededAtMs: number | null
  consecutiveFailures: number
  lastFailureAtMs: number | null
  lastError: string | null
}

const EMPTY_RECORD: MuseProbeAccountRecord = {
  inFlightUntilMs: null,
  lastProbeStartedAtMs: null,
  lastProbeCompletedAtMs: null,
  lastProbeSucceededAtMs: null,
  consecutiveFailures: 0,
  lastFailureAtMs: null,
  lastError: null
}

export type MuseProbeSkipReason =
  | 'disabled'
  | 'reading-fresh'
  | 'non-recoverable-failure'
  | 'unauthorized-billing-mode'
  | 'max-retries-reached'
  | 'cooldown-active'
  | 'interval-active'
  | 'in-flight-elsewhere'

export type MuseProbeDecision =
  | { allow: true }
  | { allow: false; reason: MuseProbeSkipReason; retryAtMs?: number; detail?: string }

const TRUTHY_ENV = new Set(['1', 'true', 'yes', 'on'])

/** Refuses probing when metered API billing or Contributor Mode is active in the environment. */
export function detectUnauthorizedMuseProbeEnv(env: NodeJS.ProcessEnv): string | null {
  if (
    [env.MUSE_API_KEY, env.META_API_KEY].some(
      (value) => typeof value === 'string' && value.trim().length > 0
    )
  ) {
    return 'Muse quota probe skipped: an API key is set. Probes are restricted to subscription sessions.'
  }
  const contributor = env.MUSE_CONTRIBUTOR_MODE?.trim().toLowerCase()
  if (contributor && TRUTHY_ENV.has(contributor)) {
    return 'Muse quota probe skipped: Contributor Mode is enabled without explicit billing authorization.'
  }
  const billingMode = env.MUSE_BILLING_MODE?.trim().toLowerCase()
  if (billingMode === 'api' || billingMode === 'metered' || billingMode === 'contributor') {
    return 'Muse quota probe skipped: metered billing or Contributor Mode is configured.'
  }
  return null
}

/** Derives a stable, non-secret account key so sessions sharing one Muse login deduplicate probes. */
export function deriveMuseAccountKey(options: {
  env: NodeJS.ProcessEnv
  accountHint?: string | null
}): string {
  const hint = options.accountHint?.trim()
  const seed = hint
    ? `muse-account:${hint}`
    : [
        'muse-env',
        options.env.MUSE_HOME?.trim() ?? '',
        options.env.MUSE_CONFIG_DIR?.trim() ?? '',
        options.env.MUSE_AUTH_PATH?.trim() ?? '',
        options.env.XDG_CONFIG_HOME?.trim() ?? '',
        options.env.HOME?.trim() ?? options.env.USERPROFILE?.trim() ?? os.homedir()
      ].join('\0')
  const hash = createHash('sha256').update(seed).digest('hex').slice(0, 16)
  return `${hint ? 'id' : 'env'}-${hash}`
}

export function classifyMuseReadOnlyState(
  readOnly: ProviderRateLimits,
  now: number,
  settings: MuseQuotaProbeSettings
): 'recoverable-missing' | 'recoverable-stale' | 'fresh' | 'non-recoverable' {
  if (readOnly.status === 'ok') {
    return isMuseQuotaReadingStale(readOnly, now, settings.inactivityThresholdMinutes)
      ? 'recoverable-stale'
      : 'fresh'
  }
  const kind = readOnly.usageMetadata?.failureKind
  // Only missing allowance after inactivity is eligible; never probe signed-out, API-key, or missing CLI states.
  if (readOnly.status === 'unavailable' && kind === 'usage-unavailable') {
    return 'recoverable-missing'
  }
  return 'non-recoverable'
}

export function evaluateMuseProbeEligibility(options: {
  readOnly: ProviderRateLimits
  settings: MuseQuotaProbeSettings
  allowProbe: boolean
  env: NodeJS.ProcessEnv
  record: MuseProbeAccountRecord
  now: number
}): MuseProbeDecision {
  const settings = normalizeMuseQuotaProbeSettings(options.settings)
  const state = classifyMuseReadOnlyState(options.readOnly, options.now, settings)
  if (state === 'fresh') {
    return { allow: false, reason: 'reading-fresh' }
  }
  if (state === 'non-recoverable') {
    return { allow: false, reason: 'non-recoverable-failure' }
  }
  if (!settings.enabled && !options.allowProbe) {
    return { allow: false, reason: 'disabled' }
  }
  const envRejection = detectUnauthorizedMuseProbeEnv(options.env)
  if (envRejection) {
    return { allow: false, reason: 'unauthorized-billing-mode', detail: envRejection }
  }
  const { record, now } = options
  if (record.inFlightUntilMs !== null && record.inFlightUntilMs > now) {
    return { allow: false, reason: 'in-flight-elsewhere', retryAtMs: record.inFlightUntilMs }
  }
  const cooldownMs = settings.cooldownMinutes * 60_000
  if (record.lastProbeStartedAtMs !== null && now < record.lastProbeStartedAtMs + cooldownMs) {
    return {
      allow: false,
      reason: 'cooldown-active',
      retryAtMs: record.lastProbeStartedAtMs + cooldownMs
    }
  }
  if (!options.allowProbe) {
    if (record.consecutiveFailures >= settings.maxRetries) {
      return { allow: false, reason: 'max-retries-reached' }
    }
    const intervalMs = settings.probeIntervalMinutes * 60_000
    if (record.lastProbeStartedAtMs !== null && now < record.lastProbeStartedAtMs + intervalMs) {
      return {
        allow: false,
        reason: 'interval-active',
        retryAtMs: record.lastProbeStartedAtMs + intervalMs
      }
    }
  }
  return { allow: true }
}

function hasQuotaWindows(
  reading: ProviderRateLimits | null | undefined
): reading is ProviderRateLimits {
  return Boolean(reading && (reading.session || reading.weekly))
}

/** Preserves the last valid quota reading with a stale flag when recovery fails or is throttled. */
export function applyMuseProbeFallback(options: {
  previousReading: ProviderRateLimits | null
  readOnly: ProviderRateLimits
  probeError?: string | null
  retryAtMs?: number
  accountKey: string
  markStale?: boolean
}): ProviderRateLimits {
  const { previousReading, readOnly, probeError, retryAtMs, accountKey, markStale = true } = options
  const previousIsNewer =
    hasQuotaWindows(previousReading) &&
    (!hasQuotaWindows(readOnly) ||
      (previousReading.usageMetadata?.observedAtMs ?? 0) >
        (readOnly.usageMetadata?.observedAtMs ?? 0))
  const preserved = previousIsNewer ? previousReading : hasQuotaWindows(readOnly) ? readOnly : null
  if (!preserved) {
    return {
      ...readOnly,
      error: probeError ?? readOnly.error,
      usageMetadata: {
        ...readOnly.usageMetadata,
        accountKey,
        ...(retryAtMs !== undefined ? { retryAtMs } : {})
      }
    }
  }
  return {
    ...preserved,
    status: probeError ? 'error' : preserved.status,
    error: probeError ?? readOnly.error ?? preserved.error,
    usageMetadata: {
      ...preserved.usageMetadata,
      accountKey,
      stale: markStale,
      ...(readOnly.usageMetadata?.failureKind
        ? { failureKind: readOnly.usageMetadata.failureKind }
        : {}),
      ...(retryAtMs !== undefined ? { retryAtMs } : {})
    }
  }
}

export function defaultMuseProbeStateDir(): string {
  return path.join(os.tmpdir(), 'orca-muse-quota-probe')
}

function ledgerPath(stateDir: string, accountKey: string): string {
  return path.join(stateDir, `account-${accountKey}.json`)
}

function parseRecord(raw: unknown): MuseProbeAccountRecord | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  const obj: Record<string, unknown> = Object.fromEntries(Object.entries(raw))
  const isNumOrNull = (value: unknown): value is number | null =>
    value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0)
  const consecutiveFailures = obj.consecutiveFailures
  const lastError = obj.lastError
  if (
    !isNumOrNull(obj.inFlightUntilMs) ||
    !isNumOrNull(obj.lastProbeStartedAtMs) ||
    !isNumOrNull(obj.lastProbeCompletedAtMs) ||
    !isNumOrNull(obj.lastProbeSucceededAtMs) ||
    !isNumOrNull(obj.lastFailureAtMs) ||
    typeof consecutiveFailures !== 'number' ||
    !Number.isInteger(consecutiveFailures) ||
    consecutiveFailures < 0 ||
    (lastError !== null && typeof lastError !== 'string')
  ) {
    return null
  }
  return {
    inFlightUntilMs: obj.inFlightUntilMs,
    lastProbeStartedAtMs: obj.lastProbeStartedAtMs,
    lastProbeCompletedAtMs: obj.lastProbeCompletedAtMs,
    lastProbeSucceededAtMs: obj.lastProbeSucceededAtMs,
    consecutiveFailures,
    lastFailureAtMs: obj.lastFailureAtMs,
    lastError
  }
}

export async function readMuseProbeAccountRecord(
  stateDir: string,
  accountKey: string
): Promise<MuseProbeAccountRecord | null> {
  try {
    const content = await readFile(ledgerPath(stateDir, accountKey), 'utf8')
    return parseRecord(JSON.parse(content))
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
      ? { ...EMPTY_RECORD }
      : null
  }
}

export async function writeMuseProbeAccountRecord(
  stateDir: string,
  accountKey: string,
  record: MuseProbeAccountRecord
): Promise<boolean> {
  const target = ledgerPath(stateDir, accountKey)
  const tmp = `${target}.${randomUUID()}.tmp`
  try {
    await mkdir(stateDir, { recursive: true })
    await writeFile(tmp, JSON.stringify(record), { encoding: 'utf8', flag: 'wx' })
    await rename(tmp, target)
    return true
  } catch {
    return false
  } finally {
    await unlink(tmp).catch(() => {})
  }
}

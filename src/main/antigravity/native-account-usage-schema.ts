import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitRuntimeTarget,
  RateLimitWindow
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AntigravityAccountVault, StoredAntigravityAccount } from './native-account-store'
import type { AntigravityNativeCredential } from './native-credential-codec'

export type StoredAntigravityUsage = {
  target: RateLimitRuntimeTarget
  rateLimits: ProviderRateLimits
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isWindow(value: unknown): value is RateLimitWindow {
  return (
    isRecord(value) &&
    typeof value.usedPercent === 'number' &&
    Number.isFinite(value.usedPercent) &&
    value.usedPercent >= 0 &&
    value.usedPercent <= 100 &&
    typeof value.windowMinutes === 'number' &&
    Number.isFinite(value.windowMinutes) &&
    value.windowMinutes >= 0 &&
    (value.resetsAt === null ||
      (typeof value.resetsAt === 'number' && Number.isFinite(value.resetsAt))) &&
    (value.resetDescription === null || typeof value.resetDescription === 'string')
  )
}

function isBucket(value: unknown): value is RateLimitBucket {
  if (!isRecord(value) || !isWindow(value)) {
    return false
  }
  const record: Record<string, unknown> = value
  return (
    typeof record.name === 'string' &&
    (record.group === undefined || typeof record.group === 'string') &&
    (record.windowName === undefined || typeof record.windowName === 'string')
  )
}

function isRuntimeTarget(value: unknown): value is RateLimitRuntimeTarget {
  return (
    isRecord(value) &&
    (value.runtime === 'host' || value.runtime === 'wsl') &&
    (value.wslDistro === null || typeof value.wslDistro === 'string')
  )
}

function isStoredRateLimits(value: unknown): value is ProviderRateLimits {
  if (!isRecord(value)) {
    return false
  }
  return (
    value.provider === 'antigravity' &&
    value.status === 'ok' &&
    typeof value.updatedAt === 'number' &&
    Number.isFinite(value.updatedAt) &&
    (value.error === null || typeof value.error === 'string') &&
    (value.session === null || isWindow(value.session)) &&
    (value.weekly === null || isWindow(value.weekly)) &&
    (value.buckets === undefined || (Array.isArray(value.buckets) && value.buckets.every(isBucket)))
  )
}

/** Filters stored vault usage readings so malformed legacy entries never fail vault decryption. */
export function sanitizeStoredAntigravityUsage(
  value: unknown
): StoredAntigravityUsage[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const valid: StoredAntigravityUsage[] = []
  for (const entry of value) {
    if (isRecord(entry) && isRuntimeTarget(entry.target) && isStoredRateLimits(entry.rateLimits)) {
      valid.push({
        target: {
          runtime: entry.target.runtime,
          wslDistro: entry.target.runtime === 'wsl' ? entry.target.wslDistro : null
        },
        rateLimits: entry.rateLimits
      })
    }
  }
  return valid.length > 0 ? valid : undefined
}

export function isSameAntigravityUsageTarget(
  left: RateLimitRuntimeTarget,
  right: RateLimitRuntimeTarget
): boolean {
  if (left.runtime !== right.runtime) {
    return false
  }
  if (left.runtime === 'host') {
    return true
  }
  return (
    (left.wslDistro?.trim().toLowerCase() ?? null) ===
    (right.wslDistro?.trim().toLowerCase() ?? null)
  )
}

/** True when a usage target matches a mutation target, allowing an unnamed default WSL target to match a named distro. */
export function antigravityTargetMatchesFetchTarget(
  fetchTarget: RateLimitRuntimeTarget,
  changedTarget: { runtime: 'host' | 'wsl'; wslDistro?: string | null }
): boolean {
  if (fetchTarget.runtime !== changedTarget.runtime) {
    return false
  }
  if (fetchTarget.runtime === 'host') {
    return true
  }
  const fetchDistro = fetchTarget.wslDistro?.trim().toLowerCase() ?? null
  const changedDistro = changedTarget.wslDistro?.trim().toLowerCase() ?? null
  return !fetchDistro || !changedDistro || fetchDistro === changedDistro
}

/** agy's token refresh drops the id_token but keeps the grant's refresh token. */
export function isSameAntigravityLogin(
  left: AntigravityNativeCredential,
  right: AntigravityNativeCredential
): boolean {
  if (left.authMethod !== right.authMethod) {
    return false
  }
  if (left.identity && right.identity) {
    return left.identity.subject === right.identity.subject
  }
  if (left.refreshToken && right.refreshToken) {
    return left.refreshToken === right.refreshToken
  }
  return left.contents === right.contents
}

export function antigravityCredentialLoginKey(
  account: StoredAntigravityAccount | undefined,
  current: AntigravityNativeCredential
): string {
  const subject = current.identity?.subject ?? account?.subject
  return `${current.authMethod}\n${subject ?? current.refreshToken ?? current.contents}`
}

export function storedAntigravityReading(
  account: StoredAntigravityAccount,
  target: RateLimitRuntimeTarget
): ProviderRateLimits | null {
  return (
    account.usage?.find((entry) => isSameAntigravityUsageTarget(entry.target, target))
      ?.rateLimits ?? null
  )
}

export function withStoredAntigravityReading(
  account: StoredAntigravityAccount,
  target: RateLimitRuntimeTarget,
  rateLimits: ProviderRateLimits
): StoredAntigravityUsage[] {
  const normalizedTarget: RateLimitRuntimeTarget =
    target.runtime === 'wsl'
      ? { runtime: 'wsl', wslDistro: target.wslDistro ?? null }
      : { runtime: 'host', wslDistro: null }
  return [
    ...(account.usage ?? []).filter((entry) => !isSameAntigravityUsageTarget(entry.target, target)),
    { target: normalizedTarget, rateLimits }
  ]
}

export function buildAntigravityAccountUsageList(
  vault: AntigravityAccountVault,
  target: RateLimitRuntimeTarget,
  activeAccountId: string | null
): AntigravityAccountUsage[] {
  return vault.accounts.map((account) => ({
    accountId: account.id,
    email: account.email,
    active: activeAccountId === account.id,
    ...(vault.selectedAccountId === account.id ? { selected: true as const } : {}),
    rateLimits: storedAntigravityReading(account, target)
  }))
}

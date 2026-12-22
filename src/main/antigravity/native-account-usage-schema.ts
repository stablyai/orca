import { antigravityBucketGroup } from '../../shared/agent-accounts/next-account-in-order'
import { createHash } from 'node:crypto'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitRuntimeTarget,
  RateLimitWindow
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AntigravityAccountVault, StoredAntigravityAccount } from './native-account-store'
import {
  resolveAntigravityLoginEmail,
  resolveStoredAntigravityEmail,
  type AntigravityNativeCredential
} from './native-credential-codec'

export type StoredAntigravityUsageSource = 'active' | 'inactive'

export type StoredAntigravityUsage = {
  target: RateLimitRuntimeTarget
  rateLimits: ProviderRateLimits
  source?: StoredAntigravityUsageSource
}

/** Digest of any login's grant, which agy's token refreshes keep; never the token itself. */
export function antigravityLoginGrant(credential: AntigravityNativeCredential): string | undefined {
  return credential.refreshToken
    ? createHash('sha256')
        .update(`${credential.authMethod}\n${credential.refreshToken}`)
        .digest('hex')
    : undefined
}

export function antigravityOAuthGrant(credential: AntigravityNativeCredential): string | undefined {
  return ['consumer', 'oauth-personal'].includes(credential.authMethod)
    ? antigravityLoginGrant(credential)
    : undefined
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
    (record.id === undefined || typeof record.id === 'string') &&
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

function sanitizeStoredRateLimits(value: unknown): ProviderRateLimits | null {
  if (
    !isRecord(value) ||
    value.provider !== 'antigravity' ||
    value.status !== 'ok' ||
    typeof value.updatedAt !== 'number' ||
    !Number.isFinite(value.updatedAt) ||
    (value.error !== null && typeof value.error !== 'string') ||
    (value.session !== null && !isWindow(value.session)) ||
    (value.weekly !== null && !isWindow(value.weekly)) ||
    (value.buckets !== undefined &&
      (!Array.isArray(value.buckets) || !value.buckets.every(isBucket)))
  ) {
    return null
  }
  const monthly = value.monthly === null || isWindow(value.monthly) ? value.monthly : undefined
  const fableWeekly =
    value.fableWeekly === null || isWindow(value.fableWeekly) ? value.fableWeekly : undefined
  return {
    provider: 'antigravity',
    session: value.session,
    weekly: value.weekly,
    ...(fableWeekly !== undefined ? { fableWeekly } : {}),
    ...(monthly !== undefined ? { monthly } : {}),
    ...(value.buckets ? { buckets: value.buckets } : {}),
    updatedAt: value.updatedAt,
    error: value.error,
    status: 'ok'
  }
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
    if (!isRecord(entry) || !isRuntimeTarget(entry.target)) {
      continue
    }
    const rateLimits = sanitizeStoredRateLimits(entry.rateLimits)
    const source =
      entry.source === 'active' || entry.source === 'inactive' ? entry.source : undefined
    if (rateLimits) {
      valid.push({
        target: {
          runtime: entry.target.runtime,
          wslDistro: entry.target.runtime === 'wsl' ? entry.target.wslDistro : null
        },
        rateLimits,
        ...(source ? { source } : {})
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

// Pre-fix macOS inactive probes wrote untagged host readings that could mirror the active Keychain login (#68348).
function isTrustedStoredAntigravityUsage(
  entry: StoredAntigravityUsage,
  target: RateLimitRuntimeTarget,
  platform: NodeJS.Platform
): boolean {
  return !(platform === 'darwin' && target.runtime === 'host' && entry.source !== 'active')
}

export function storedAntigravityReading(
  account: StoredAntigravityAccount,
  target: RateLimitRuntimeTarget,
  platform: NodeJS.Platform = process.platform
): ProviderRateLimits | null {
  const entry = account.usage?.find((item) => isSameAntigravityUsageTarget(item.target, target))
  return entry && isTrustedStoredAntigravityUsage(entry, target, platform) ? entry.rateLimits : null
}

export function withStoredAntigravityReading(
  account: StoredAntigravityAccount,
  target: RateLimitRuntimeTarget,
  rateLimits: ProviderRateLimits,
  source: StoredAntigravityUsageSource
): StoredAntigravityUsage[] {
  const previous = storedAntigravityReading(account, target)
  // A partial response can omit an entire model group.
  const reported = new Set(rateLimits.buckets?.map(antigravityBucketGroup))
  for (const id of rateLimits.usageMetadata?.antigravityDisabledBucketIds ?? []) {
    reported.add(antigravityBucketGroup({ id }))
  }
  const retained = previous?.buckets?.filter(
    (b) =>
      b.usedPercent >= 100 &&
      b.resetsAt !== null &&
      b.resetsAt > rateLimits.updatedAt &&
      !reported.has(antigravityBucketGroup(b))
  )
  if (reported.size === 1 && retained?.length) {
    rateLimits = { ...rateLimits, buckets: [...(rateLimits.buckets ?? []), ...retained] }
  }
  const normalizedTarget: RateLimitRuntimeTarget =
    target.runtime === 'wsl'
      ? { runtime: 'wsl', wslDistro: target.wslDistro ?? null }
      : { runtime: 'host', wslDistro: null }
  return [
    ...(account.usage ?? []).filter((entry) => !isSameAntigravityUsageTarget(entry.target, target)),
    { target: normalizedTarget, rateLimits, source }
  ]
}

export function buildAntigravityAccountUsageList(
  vault: AntigravityAccountVault,
  target: RateLimitRuntimeTarget,
  activeAccountId: string | null
): AntigravityAccountUsage[] {
  return vault.accounts.map((account) => ({
    accountId: account.id,
    email: resolveStoredAntigravityEmail(account),
    ...(account.displayName ? { displayName: account.displayName } : {}),
    active: activeAccountId === account.id,
    ...(vault.selectedAccountId === account.id ? { selected: true as const } : {}),
    rateLimits: storedAntigravityReading(account, target)
  }))
}

export function resolveRecordedAntigravityAccount(
  vault: AntigravityAccountVault,
  before:
    | {
        kind: 'credential'
        credential: AntigravityNativeCredential
        accountId: string | null
        email: string | null
      }
    | { kind: 'keychain'; accountId: string | null; email: string | null },
  after: {
    activeAccountId: string | null
    subjectKnown?: boolean
    login:
      | { kind: 'credential'; credential: AntigravityNativeCredential }
      | { kind: 'keychain'; email: string | null }
  }
): { id: string | null; email: string | null } {
  const saved =
    (after.activeAccountId
      ? vault.accounts.find((e) => e.id === after.activeAccountId)
      : undefined) ??
    (before.accountId ? vault.accounts.find((e) => e.id === before.accountId) : undefined)
  const id = saved?.id ?? null
  if (after.login.kind === 'credential') {
    const beforeIdentity = before.kind === 'credential' ? before.credential.identity : null
    const hasSubject =
      after.login.credential.identity !== null || beforeIdentity !== null || Boolean(saved?.subject)
    if (hasSubject) {
      return {
        id,
        email:
          after.login.credential.identity?.email ?? saved?.email ?? beforeIdentity?.email ?? null
      }
    }
    return {
      id,
      email: resolveAntigravityLoginEmail(after.login.credential, saved) ?? before.email
    }
  }
  const hasSubject = after.subjectKnown === true || Boolean(saved?.subject)
  const savedEmail = saved
    ? hasSubject
      ? saved.email
      : resolveStoredAntigravityEmail(saved)
    : null
  return { id, email: after.login.email ?? savedEmail ?? (hasSubject ? null : before.email) }
}

import { isAccountInReserve } from '../../shared/agent-accounts/account-tier-order'
import type { AccountTiers } from '../../shared/settings/provider-account-tiers'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleChainHead } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { getOptionalEmailAccountInlineLabel } from '../../shared/agent-accounts/managed-account-display-names'
import { cutCooldownResetAt } from '../../shared/settings/host-owned-settings'
import { readAgyConversationBackend } from './agy-conversation-backend'
import type { StoredAntigravityAccount } from './native-account-store'
import type { AntigravityNativeCredential } from './native-credential-codec'
import { storedAntigravityReading } from './native-account-usage-schema'

export type AgyQuotaGroup = 'gemini' | '3p' | 'all'

/** Maps an Antigravity model id to its shared quota group; unknown models cool all groups. */
export function agyQuotaGroup(model?: string): AgyQuotaGroup {
  const id = model?.trim()
  if (!id) {
    return 'all'
  }
  if (/^(?:google\/)?(?:gemini|gemma)-|^tab_/i.test(id)) {
    return 'gemini'
  }
  if (/^(?:anthropic\/|openai\/)?(?:claude-|gpt-|o[134](?:-|$))/i.test(id)) {
    return '3p'
  }
  return 'all'
}

export function agyRecordResumeCursor(
  record: Pick<AgentSessionRecord, 'provider' | 'providerHandleChain'> | null | undefined
): string | null | undefined {
  if (record?.provider !== 'antigravity' || !record.providerHandleChain?.length) {
    return null
  }
  const handle = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
  return handle?.agent === 'antigravity' && handle.transport === 'acp'
    ? handle.resumeCursor
    : undefined
}

export function agyRecordQuotaGroup(
  record: Pick<AgentSessionRecord, 'provider' | 'providerHandleChain'> | null | undefined,
  cache?: Map<string, { cursor: string | undefined; group: string }>,
  sessionId?: string
): string {
  const cursor = agyRecordResumeCursor(record)
  if (cursor === null) {
    return ''
  }
  if (cache && sessionId) {
    const cached = cache.get(sessionId)
    if (cached && cached.cursor === cursor) {
      return cached.group
    }
  }
  const group = agyQuotaGroup(readAgyConversationBackend(cursor)?.model)
  if (cache && sessionId) {
    cache.set(sessionId, { cursor, group })
  }
  return group
}

export function agyCooldownKey(accountId: string, group: AgyQuotaGroup): string {
  return `${accountId}:${group}`
}

export function isAgyAccountCoolingDown(
  cooldowns: Readonly<Record<string, number>> | undefined,
  accountId: string,
  group: AgyQuotaGroup,
  now: number
): boolean {
  if (!cooldowns) {
    return false
  }
  if ((cooldowns[agyCooldownKey(accountId, 'all')] ?? 0) > now) {
    return true
  }
  if (group === 'all') {
    return (
      (cooldowns[agyCooldownKey(accountId, 'gemini')] ?? 0) > now ||
      (cooldowns[agyCooldownKey(accountId, '3p')] ?? 0) > now
    )
  }
  return (cooldowns[agyCooldownKey(accountId, group)] ?? 0) > now
}

export function isAgyCredentialSignedIn(
  parsed: Pick<AntigravityNativeCredential, 'refreshToken' | 'accessTokenExpiresAt'>,
  now: number
): boolean {
  return (
    Boolean(parsed.refreshToken) ||
    parsed.accessTokenExpiresAt === null ||
    parsed.accessTokenExpiresAt > now
  )
}

export function pickAgySwitchCandidate(
  backups: readonly { account: StoredAntigravityAccount }[],
  cooldowns: Readonly<Record<string, number>> | undefined,
  group: AgyQuotaGroup,
  target: RateLimitRuntimeTarget,
  now: number,
  staleMs: number,
  tierPolicy?: { tiers: AccountTiers; reserveAllowed: boolean }
): { accountId: string; label: string; reserveCrunch?: true } | undefined {
  let allPrimarySpent = true
  for (const { account } of backups) {
    const reserve = isAccountInReserve(tierPolicy?.tiers, account.id)
    if (reserve && !tierPolicy?.reserveAllowed && !allPrimarySpent) {
      continue
    }
    const reading = storedAntigravityReading(account, target)
    if (
      isAgyAccountCoolingDown(cooldowns, account.id, group, now) ||
      agyReadingVetoesGroup(reading, group, now, staleMs)
    ) {
      continue
    }
    if (!reserve) {
      allPrimarySpent = false
    }
    if (
      tierPolicy &&
      (reading?.status !== 'ok' ||
        reading.error !== null ||
        now - reading.updatedAt > staleMs ||
        !reading.buckets?.some((bucket) => matchesQuotaGroup(bucket, group)))
    ) {
      continue
    }
    return {
      accountId: account.id,
      label: getOptionalEmailAccountInlineLabel(account, 'Google account'),
      ...(reserve && !tierPolicy?.reserveAllowed ? { reserveCrunch: true } : {})
    }
  }
  return undefined
}

export function parseEligibleAgySwitchCut<
  T extends {
    id: string
    record: Pick<AgentSessionRecord, 'launchedAccount' | 'providerHandleChain' | 'accountHome'>
    cut: {
      chain: number
      turnEndedAt: number
      fence?: number
      resetsAt?: number
      turnItemId: string
    }
    home: AgentSessionRecord['accountHome']
  }
>(
  trigger: T,
  after: number,
  now: number,
  handled: ReadonlySet<string>,
  deps: {
    cutId: string
    isCurrent: (cut: T) => boolean
    source: string | undefined
    sameHome: boolean
  }
) {
  const { cut, record } = trigger
  if (
    cut.chain !== 0 ||
    cut.turnEndedAt <= after ||
    cut.turnEndedAt > now ||
    cutCooldownResetAt(cut, now) <= now ||
    handled.has(deps.cutId) ||
    !deps.source ||
    !deps.sameHome ||
    !deps.isCurrent(trigger)
  ) {
    return undefined
  }
  const handle = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
  const resumable = handle?.agent === 'antigravity' && handle.transport === 'acp'
  const backend = resumable ? readAgyConversationBackend(handle.resumeCursor) : undefined
  if (!resumable || backend?.auth !== 'agy-login') {
    return undefined
  }
  return {
    trigger,
    cutId: deps.cutId,
    source: deps.source,
    handle,
    group: agyQuotaGroup(backend.model)
  }
}

export function collectAgyGroupResets<
  T extends {
    id: string
    record: Pick<AgentSessionRecord, 'launchedAccount' | 'providerHandleChain'>
    cut: {
      chain: number
      turnEndedAt: number
      fence?: number
      resetsAt?: number
      turnItemId: string
    }
  }
>(
  cuts: readonly T[],
  source: string,
  group: AgyQuotaGroup,
  cutId: string,
  resetAt: number,
  now: number,
  deps: {
    isCurrent: (cut: T) => boolean
    launchAccountId: (cut: T) => string | undefined
    cutIdentity: (cut: T) => string
  }
) {
  const groupResets: Record<string, number> = {}
  const handledIds = [cutId]
  for (const other of cuts) {
    if (
      other.cut.chain !== 0 ||
      other.cut.turnEndedAt > now ||
      !deps.isCurrent(other) ||
      deps.launchAccountId(other) !== source
    ) {
      continue
    }
    const h = agentSessionProviderHandleChainHead(other.record.providerHandleChain)?.handle
    if (h?.agent !== 'antigravity' || h.transport !== 'acp') {
      continue
    }
    const otherGroup = agyQuotaGroup(readAgyConversationBackend(h.resumeCursor)?.model)
    const otherReset = cutCooldownResetAt(other.cut, now)
    if (otherReset <= now) {
      continue
    }
    if (otherGroup === group) {
      resetAt = Math.max(resetAt, otherReset)
      handledIds.push(deps.cutIdentity(other))
    } else {
      const key = agyCooldownKey(source, otherGroup)
      groupResets[key] = Math.max(groupResets[key] ?? 0, otherReset)
    }
  }
  return { resetAt, handledIds, groupResets }
}

/** Optional veto from a fresh cached reading: only a matching group bucket at 0 remaining vetoes. */
export function agyReadingVetoesGroup(
  reading: ProviderRateLimits | null | undefined,
  group: AgyQuotaGroup,
  now: number,
  staleMs: number
): boolean {
  if (
    !reading ||
    reading.status !== 'ok' ||
    reading.error !== null ||
    reading.extraUsage?.enabled ||
    now - reading.updatedAt > staleMs ||
    !reading.buckets?.length
  ) {
    return false
  }
  return reading.buckets.some(
    (bucket) =>
      matchesQuotaGroup(bucket, group) &&
      bucket.usedPercent >= 100 &&
      (bucket.resetsAt === null || bucket.resetsAt > now)
  )
}

function matchesQuotaGroup(
  bucket: NonNullable<ProviderRateLimits['buckets']>[number],
  group: AgyQuotaGroup
): boolean {
  if (group === 'all') {
    return true
  }
  if (bucket.id) {
    return bucket.id.startsWith(`${group}-`)
  }
  return Boolean(bucket.group && /^gemini\b/i.test(bucket.group) === (group === 'gemini'))
}

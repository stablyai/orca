import { normalizeProviderAccountOrder } from '../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type { HostUsageLimitCut } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { usageLimitCutLaunch } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { STALE_THRESHOLD_MS } from '../rate-limits/service/service-types'
import { isAntigravityHostAccountHome } from './antigravity-host-acp'
import type { StoredAntigravityAccount } from './native-account-store'
import {
  resolvePromptFreeLogin,
  type AntigravityUsageReadDeps
} from './native-account-usage-reading'
import { antigravityOAuthGrant } from './native-account-usage-schema'

export type AntigravityQuotaLaunch = { fence: number; modelId: string } & (
  | { environment: NodeJS.ProcessEnv }
  | { hostCredential: true }
)
export type AntigravityQuotaCut = {
  hostId: string
  record: Pick<AgentSessionRecord, 'provider' | 'location' | 'launchedAccount'>
  cut: HostUsageLimitCut
  /** The concrete model and effective process environment witnessed at the cut's launch fence. */
  launch: AntigravityQuotaLaunch
}

export type AntigravityQuotaEvidence = {
  accountId: string
  spentUntil: number
  candidates: { accountId: string; label: string; validUntil: number }[]
  validUntil: number
}

function fresh(updatedAt: number, now: number): boolean {
  return updatedAt >= now - STALE_THRESHOLD_MS && updatedAt <= now
}

export function antigravityQuotaSource(
  { hostId, record, cut, launch }: AntigravityQuotaCut,
  reading: ProviderRateLimits | null,
  now: number
): string | undefined {
  // The Gemini models weekly pool is the only included pool mapped by the verified agy fixtures.
  if (
    !/^gemini-3\.5-flash(?:-(?:low|medium|high))?$/.test(launch.modelId) ||
    record.provider !== 'antigravity' ||
    record.location.executionHostId !== hostId ||
    record.location.wslDistro !== null ||
    cut.fence !== launch.fence ||
    cut.turnEndedAt === undefined ||
    !fresh(cut.turnEndedAt, now) ||
    (cut.resetsAt !== undefined && !(cut.resetsAt > now)) ||
    reading?.status !== 'ok' ||
    reading.provider !== 'antigravity' ||
    reading.error !== null ||
    !fresh(reading.updatedAt, now) ||
    reading.extraUsage
  ) {
    return undefined
  }
  const { home, accountId } = usageLimitCutLaunch(record.launchedAccount, cut.fence)
  const slot = reading.usageMetadata?.readingAccount
  const quota = reading.usageMetadata?.antigravityQuota
  return home &&
    isAntigravityHostAccountHome(home) &&
    accountId &&
    reading.usageMetadata?.account?.id === accountId &&
    slot?.accountId === accountId &&
    slot.runtime === 'host' &&
    slot.wslDistro === null &&
    quota?.pool === 'gemini-weekly' &&
    quota.remainingFraction === 0 &&
    quota.resetsAt > now
    ? accountId
    : undefined
}

export async function readStoredAntigravityQuotaEvidence(
  deps: AntigravityUsageReadDeps,
  accountId: string,
  reading: ProviderRateLimits,
  clock: () => number
): Promise<AntigravityQuotaEvidence | null> {
  if (!deps.accountSwitchingEnabled()) {
    return null
  }
  const vault = await deps.store.read()
  const selected = vault.accounts.find((account) => account.id === accountId)
  if (!deps.accountSwitchingEnabled() || !selected || vault.selectedAccountId !== accountId) {
    return null
  }
  const { login } = await resolvePromptFreeLogin(deps, vault, false)
  const now = clock()
  const checkedQuota = (account: StoredAntigravityAccount) => {
    const cached = account.usage?.find(
      ({ target }) => target.runtime === 'host' && target.wslDistro === null
    )
    const quota = cached?.quotaEvidence
    if (
      !cached ||
      quota?.accountId !== account.id ||
      cached.rateLimits.status !== 'ok' ||
      cached.rateLimits.error !== null ||
      !fresh(cached.rateLimits.updatedAt, now) ||
      !(quota.resetsAt > now) ||
      quota.grant !== antigravityOAuthGrant(deps.parseCredential(account.credentials))
    ) {
      return null
    }
    return {
      ...quota,
      updatedAt: cached.rateLimits.updatedAt,
      validUntil: Math.min(quota.resetsAt, cached.rateLimits.updatedAt + STALE_THRESHOLD_MS)
    }
  }
  const source = checkedQuota(selected)
  if (
    !deps.accountSwitchingEnabled() ||
    !source ||
    source.remainingFraction !== 0 ||
    source.updatedAt !== reading.updatedAt ||
    source.resetsAt !== reading.usageMetadata?.antigravityQuota?.resetsAt ||
    login?.accountId !== accountId ||
    login.oauthGrant !== source.grant
  ) {
    return null
  }
  return {
    accountId,
    spentUntil: source.resetsAt,
    validUntil: source.validUntil,
    candidates: normalizeProviderAccountOrder(vault.accounts, vault.accountOrder).flatMap(
      (account) => {
        if (
          account.id === accountId ||
          (selected.subject && selected.subject === account.subject)
        ) {
          return []
        }
        const quota = checkedQuota(account)
        return quota && quota.remainingFraction > 0 && quota.grant !== source.grant
          ? [
              {
                accountId: account.id,
                label: account.email ?? 'Google account',
                validUntil: quota.validUntil
              }
            ]
          : []
      }
    )
  }
}

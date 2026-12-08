import { isCodexUsageSignInRequired } from '../../../shared/agent-accounts/codex/codex-auth-errors'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import type { ClaudeRejectedToken } from '../providers/claude/claude-usage-fetch-options'
import {
  STALE_THRESHOLD_MS,
  type InactiveCodexAccountInfo,
  type InactiveCodexHome,
  type SwitchAccountCheckEntry,
  type SwitchAccountCheckResult
} from './service-types'

const SWITCH_CHECK_RETRY_DELAY_MS = 2_000
const MAX_SWITCH_ACCOUNT_CHECKS = 64

export type SwitchAccountClaudeReadContext = {
  allowUsagePanelSupplement: boolean
  networkProxySettings?: NetworkProxySettings
  readsByHome: Map<string, Promise<ProviderRateLimits>>
  rejectedTokensByHome: Map<string, ClaudeRejectedToken>
}

export type SwitchAccountCheckHost = {
  checks: Map<string, SwitchAccountCheckEntry>
  isEnabled: (provider: 'claude' | 'codex') => boolean
  isRetryAfterActive: (provider: 'claude' | 'codex', accountId: string) => boolean
  findClaudeAccount: (accountId: string) => InactiveClaudeAccount | undefined
  findCodexAccount: (accountId: string) => InactiveCodexAccountInfo | undefined
  beginCycle: (provider: 'claude' | 'codex') => { controller: AbortController; signal: AbortSignal }
  finishCycle: (controller: AbortController) => void
  setFetching: (provider: 'claude' | 'codex', accountId: string, active: boolean) => void
  claudeReadContext: () => SwitchAccountClaudeReadContext
  networkProxySettings: () => NetworkProxySettings | undefined
  getCachedClaude: (accountId: string) => ProviderRateLimits | null
  applyClaudeReading: (
    accountId: string,
    fresh: ProviderRateLimits,
    before: ProviderRateLimits | null,
    startedAt: number
  ) => void
  applyCodexReading: (accountId: string, fresh: ProviderRateLimits) => void
}

function classifySwitchCheckReading(
  provider: 'claude' | 'codex',
  reading: ProviderRateLimits
): SwitchAccountCheckResult {
  const failure = reading.usageMetadata?.failureKind
  const rejected =
    provider === 'codex'
      ? reading.status === 'error' &&
        failure !== 'stale-token' &&
        isCodexUsageSignInRequired(reading)
      : failure === 'missing-credentials'
  if (rejected) {
    return { kind: 'rejected', signedOutAt: reading.updatedAt }
  }
  if (reading.status === 'ok' || reading.status === 'unavailable' || failure === 'stale-token') {
    return { kind: 'ok', reading }
  }
  return { kind: 'unchecked' }
}

function recordSwitchCheck(
  checks: Map<string, SwitchAccountCheckEntry>,
  key: string,
  result: SwitchAccountCheckResult
): void {
  const now = Date.now()
  if (checks.size >= MAX_SWITCH_ACCOUNT_CHECKS) {
    for (const [entryKey, entry] of checks) {
      if (
        entry.status === 'settled' &&
        entry.result.kind !== 'rejected' &&
        now - entry.settledAt > STALE_THRESHOLD_MS
      ) {
        checks.delete(entryKey)
      }
    }
  }
  checks.set(key, { status: 'settled', result, settledAt: now })
}

async function readSingleCodex(
  host: SwitchAccountCheckHost,
  account: InactiveCodexAccountInfo,
  home: Extract<InactiveCodexHome, { kind: 'ready' }>,
  signal: AbortSignal
): Promise<ProviderRateLimits | null> {
  const { fetchCodexRateLimits } = await import('../providers/codex/codex-fetcher')
  if (signal.aborted) {
    return null
  }
  const fresh = await fetchCodexRateLimits({
    codexHomePath: home.managedHomePath,
    readingAccount: account.readingAccount,
    networkProxySettings: host.networkProxySettings(),
    signal
  })
  if (!signal.aborted) {
    host.applyCodexReading(account.id, fresh)
  }
  return fresh
}

async function readSingleClaude(
  host: SwitchAccountCheckHost,
  account: InactiveClaudeAccount,
  signal: AbortSignal
): Promise<ProviderRateLimits | null> {
  const { fetchInactiveClaudeAccountUsage } =
    await import('../providers/claude/claude-managed-account-usage')
  if (signal.aborted) {
    return null
  }
  const before = host.getCachedClaude(account.id)
  const startedAt = Date.now()
  const fresh = await fetchInactiveClaudeAccountUsage(account, {
    ...host.claudeReadContext(),
    signal
  })
  if (!signal.aborted) {
    host.applyClaudeReading(account.id, fresh, before, startedAt)
  }
  return fresh
}

/** Lazy per-candidate login check before an automatic switch, deduped and capped per 30 min. */
export function runSwitchAccountCheck(
  host: SwitchAccountCheckHost,
  provider: 'claude' | 'codex',
  accountId: string,
  lastAuthenticatedAt = 0
): Promise<SwitchAccountCheckResult> {
  const key = `${provider}:${accountId}:${lastAuthenticatedAt}`
  const existing = host.checks.get(key)
  if (existing?.status === 'in-flight') {
    return existing.promise
  }
  if (existing?.status === 'settled') {
    if (
      existing.result.kind === 'rejected' ||
      Date.now() - existing.settledAt <= STALE_THRESHOLD_MS
    ) {
      return Promise.resolve(existing.result)
    }
    host.checks.delete(key)
  }
  if (!host.isEnabled(provider) || host.isRetryAfterActive(provider, accountId)) {
    return Promise.resolve({ kind: 'skipped' })
  }
  const claudeAccount = provider === 'claude' ? host.findClaudeAccount(accountId) : undefined
  const codexAccount = provider === 'codex' ? host.findCodexAccount(accountId) : undefined
  if (!claudeAccount && !codexAccount) {
    return Promise.resolve({ kind: 'skipped' })
  }

  let settled = false
  const promise = (async (): Promise<SwitchAccountCheckResult> => {
    const { controller, signal } = host.beginCycle(provider)
    let result: SwitchAccountCheckResult = { kind: 'unchecked' }
    try {
      let codexHome: Extract<InactiveCodexHome, { kind: 'ready' }> | undefined
      if (codexAccount) {
        const resolved = await codexAccount.resolveHome()
        if (signal.aborted) {
          return (result = { kind: 'unchecked' })
        }
        if (resolved.kind === 'skip' || resolved.backendUsageOnly) {
          return (result = { kind: 'skipped' })
        }
        codexHome = resolved
      }
      host.setFetching(provider, accountId, true)
      for (let attempt = 0; attempt < 2; attempt++) {
        if (signal.aborted) {
          return (result = { kind: 'unchecked' })
        }
        const fresh = codexAccount
          ? await readSingleCodex(host, codexAccount, codexHome!, signal)
          : await readSingleClaude(host, claudeAccount!, signal)
        if (signal.aborted || !fresh) {
          return (result = { kind: 'unchecked' })
        }
        if (
          attempt === 0 &&
          fresh.status === 'error' &&
          fresh.usageMetadata?.failureKind === 'network'
        ) {
          await delayUnlessAborted(SWITCH_CHECK_RETRY_DELAY_MS, signal)
          continue
        }
        return (result = classifySwitchCheckReading(provider, fresh))
      }
      return (result = { kind: 'unchecked' })
    } catch {
      return (result = { kind: 'unchecked' })
    } finally {
      settled = true
      host.setFetching(provider, accountId, false)
      host.finishCycle(controller)
      if (result.kind === 'skipped') {
        host.checks.delete(key)
      } else {
        recordSwitchCheck(host.checks, key, result)
      }
    }
  })()
  if (!settled) {
    host.checks.set(key, { status: 'in-flight', promise })
  }
  return promise
}

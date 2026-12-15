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

export type SwitchAccountCheckProvider = 'claude' | 'codex' | 'antigravity'

export type SwitchAccountCheckHost = {
  checks: Map<string, SwitchAccountCheckEntry>
  isEnabled: (provider: SwitchAccountCheckProvider) => boolean
  isRetryAfterActive: (provider: SwitchAccountCheckProvider, accountId: string) => boolean
  findClaudeAccount: (accountId: string) => InactiveClaudeAccount | undefined
  findCodexAccount: (accountId: string) => InactiveCodexAccountInfo | undefined
  verifyAntigravityAccount?: (
    accountId: string,
    signal: AbortSignal
  ) => Promise<{ result: SwitchAccountCheckResult; aborted?: boolean }>
  beginCycle: (provider: SwitchAccountCheckProvider) => {
    controller: AbortController
    signal: AbortSignal
  }
  finishCycle: (controller: AbortController) => void
  setFetching: (provider: SwitchAccountCheckProvider, accountId: string, active: boolean) => void
  claudeReadContext: () => {
    allowUsagePanelSupplement: boolean
    networkProxySettings?: NetworkProxySettings
    readsByHome: Map<string, Promise<ProviderRateLimits>>
    rejectedTokensByHome: Map<string, ClaudeRejectedToken>
  }
  networkProxySettings: () => NetworkProxySettings | undefined
  getCachedClaude: (accountId: string) => ProviderRateLimits | null
  applyClaudeReading: (
    accountId: string,
    fresh: ProviderRateLimits,
    before: ProviderRateLimits | null,
    startedAt: number
  ) => void
  applyCodexReading: (accountId: string, fresh: ProviderRateLimits) => void
  fetchCodexForHome: (
    account: InactiveCodexAccountInfo,
    home: Extract<InactiveCodexHome, { kind: 'ready' }>,
    signal: AbortSignal
  ) => Promise<ProviderRateLimits | null>
}

function classifySwitchCheckReading(
  provider: 'claude' | 'codex',
  reading: ProviderRateLimits
): SwitchAccountCheckResult {
  const failure = reading.usageMetadata?.failureKind
  const codexRejected =
    (reading.status === 'error' &&
      failure !== 'stale-token' &&
      isCodexUsageSignInRequired(reading)) ||
    (reading.status === 'unavailable' &&
      failure !== 'usage-unavailable' &&
      /not signed in/i.test(reading.error ?? ''))
  if (provider === 'codex' ? codexRejected : failure === 'missing-credentials') {
    return { kind: 'rejected', signedOutAt: reading.updatedAt }
  }
  if (
    reading.status === 'ok' ||
    (reading.status === 'unavailable' && failure === 'usage-unavailable') ||
    failure === 'stale-token'
  ) {
    return { kind: 'ok', reading }
  }
  return { kind: 'unchecked' }
}

function setBoundedSwitchCheck(
  checks: Map<string, SwitchAccountCheckEntry>,
  key: string,
  entry: SwitchAccountCheckEntry
): void {
  checks.delete(key)
  while (checks.size >= MAX_SWITCH_ACCOUNT_CHECKS) {
    const oldest = checks.keys().next().value
    if (oldest === undefined) {
      break
    }
    checks.delete(oldest)
  }
  checks.set(key, entry)
}

async function readSingleCodex(
  host: SwitchAccountCheckHost,
  account: InactiveCodexAccountInfo,
  home: Extract<InactiveCodexHome, { kind: 'ready' }>,
  signal: AbortSignal,
  isStillCurrent: () => boolean
): Promise<ProviderRateLimits | null> {
  if (signal.aborted || !isStillCurrent()) {
    return null
  }
  const fresh = await host.fetchCodexForHome(account, home, signal)
  if (
    fresh &&
    !signal.aborted &&
    isStillCurrent() &&
    fresh.usageMetadata?.failureKind !== 'stale-token'
  ) {
    host.applyCodexReading(account.id, fresh)
  }
  return fresh
}

async function readSingleClaude(
  host: SwitchAccountCheckHost,
  account: InactiveClaudeAccount,
  signal: AbortSignal,
  isStillCurrent: () => boolean
): Promise<ProviderRateLimits | null> {
  const { fetchInactiveClaudeAccountUsage } =
    await import('../providers/claude/claude-managed-account-usage')
  if (signal.aborted || !isStillCurrent()) {
    return null
  }
  const before = host.getCachedClaude(account.id)
  const startedAt = Date.now()
  const fresh = await fetchInactiveClaudeAccountUsage(account, {
    ...host.claudeReadContext(),
    signal
  })
  if (!signal.aborted && isStillCurrent() && fresh.usageMetadata?.failureKind !== 'stale-token') {
    host.applyClaudeReading(account.id, fresh, before, startedAt)
  }
  return fresh
}

function cachedSwitchCheck(
  entry: SwitchAccountCheckEntry | undefined,
  lastAuthenticatedAt: number
): SwitchAccountCheckResult | undefined {
  return entry?.status === 'settled' &&
    entry.lastAuthenticatedAt === lastAuthenticatedAt &&
    (entry.result.kind === 'rejected' || Date.now() - entry.settledAt <= STALE_THRESHOLD_MS)
    ? entry.result
    : undefined
}

/** What `runSwitchAccountCheck` would answer from a settled check, without starting one. */
export function peekSwitchAccountCheck(
  host: Pick<SwitchAccountCheckHost, 'checks' | 'isEnabled'>,
  provider: SwitchAccountCheckProvider,
  accountId: string,
  lastAuthenticatedAt = 0
): SwitchAccountCheckResult {
  if (!host.isEnabled(provider)) {
    return { kind: 'skipped' }
  }
  return (
    cachedSwitchCheck(host.checks.get(`${provider}:${accountId}`), lastAuthenticatedAt) ?? {
      kind: 'unchecked'
    }
  )
}

/** Lazy per-candidate login check before an automatic switch, deduped and capped per 30 min. */
export function runSwitchAccountCheck(
  host: SwitchAccountCheckHost,
  provider: SwitchAccountCheckProvider,
  accountId: string,
  lastAuthenticatedAt = 0
): Promise<SwitchAccountCheckResult> {
  if (!host.isEnabled(provider)) {
    return Promise.resolve({ kind: 'skipped' })
  }
  const key = `${provider}:${accountId}`
  const existing = host.checks.get(key)
  if (existing?.status === 'in-flight' && existing.lastAuthenticatedAt === lastAuthenticatedAt) {
    return existing.promise
  }
  const cached = cachedSwitchCheck(existing, lastAuthenticatedAt)
  if (cached) {
    return Promise.resolve(cached)
  }
  if (host.isRetryAfterActive(provider, accountId)) {
    return Promise.resolve({ kind: 'skipped' })
  }
  const claudeAccount = provider === 'claude' ? host.findClaudeAccount(accountId) : undefined
  const codexAccount = provider === 'codex' ? host.findCodexAccount(accountId) : undefined
  if (
    provider === 'antigravity' ? !host.verifyAntigravityAccount : !claudeAccount && !codexAccount
  ) {
    return Promise.resolve({ kind: 'skipped' })
  }

  let registered = false
  let settled = false
  const isStillCurrent = (): boolean => {
    if (!registered) {
      return true
    }
    const cur = host.checks.get(key)
    return cur?.status === 'in-flight' && cur.promise === promise
  }
  const promise = (async (): Promise<SwitchAccountCheckResult> => {
    const { controller, signal } = host.beginCycle(provider)
    let markedFetching = false
    let aborted = false
    let result: SwitchAccountCheckResult = { kind: 'unchecked' }
    try {
      if (provider === 'antigravity') {
        const checked = await host.verifyAntigravityAccount!(accountId, signal)
        aborted = Boolean(checked.aborted) || signal.aborted || !isStillCurrent()
        return (result = aborted ? { kind: 'unchecked' } : checked.result)
      }
      let codexHome: Extract<InactiveCodexHome, { kind: 'ready' }> | undefined
      if (codexAccount) {
        const resolved = await codexAccount.resolveHome()
        if (signal.aborted) {
          aborted = true
          return (result = { kind: 'unchecked' })
        }
        if (resolved.kind === 'skip' || resolved.backendUsageOnly) {
          return (result = { kind: 'skipped' })
        }
        codexHome = resolved
      }
      if (!isStillCurrent()) {
        aborted = true
        return (result = { kind: 'unchecked' })
      }
      host.setFetching(provider, accountId, true)
      markedFetching = true
      for (let attempt = 0; attempt < 2; attempt++) {
        if (signal.aborted || !isStillCurrent()) {
          aborted = true
          return (result = { kind: 'unchecked' })
        }
        const fresh = codexAccount
          ? await readSingleCodex(host, codexAccount, codexHome!, signal, isStillCurrent)
          : await readSingleClaude(host, claudeAccount!, signal, isStillCurrent)
        if (signal.aborted || !isStillCurrent() || !fresh) {
          aborted = signal.aborted || !isStillCurrent()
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
      aborted = signal.aborted
      return (result = { kind: 'unchecked' })
    } finally {
      settled = true
      if (markedFetching) {
        host.setFetching(provider, accountId, false)
      }
      host.finishCycle(controller)
      if (isStillCurrent()) {
        if (result.kind === 'skipped' || aborted) {
          host.checks.delete(key)
        } else {
          setBoundedSwitchCheck(host.checks, key, {
            status: 'settled',
            lastAuthenticatedAt,
            result,
            settledAt: Date.now()
          })
        }
      }
    }
  })()
  if (!settled) {
    setBoundedSwitchCheck(host.checks, key, { status: 'in-flight', lastAuthenticatedAt, promise })
    registered = true
  }
  return promise
}

import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  getClaudeProfileRouter,
  getClaudeWslProfileRouter
} from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { requireRunningForReads } from '../../../claude-accounts/profiles/wsl/claude-profile-wsl-address'
import { toWindowsWslPath } from '#shared/file-access/wsl-paths'
import type { ClaudeManagedAccountUsageOptions } from './claude-usage-fetch-options'
import type { ClaudeUsageAdmissionOutcome } from './claude-usage-holds'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import { fetchActiveClaudeRateLimits } from './claude-active-usage-fetch'
import { claudeUsageUnavailable, makeClaudeUsageResult } from './claude-usage-result'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '#shared/agent-accounts/host-system-default-usage'

/** Derive host account folders from account ids, never stored paths. */
export type InactiveClaudeAccount = {
  id: string
  managedAuthRuntime?: 'host' | 'wsl'
  wslDistro?: string | null
  wslLinuxAuthPath?: string | null
}

export async function fetchInactiveClaudeAccountUsage(
  account: InactiveClaudeAccount,
  options: ClaudeManagedAccountUsageOptions = {}
): Promise<ProviderRateLimits> {
  const limits = await readInactiveClaudeAccountUsage(account, options)
  // A failure before any login was read still belongs to the account it was for.
  return limits.usageMetadata?.attemptedAccount || limits.status === 'ok'
    ? limits
    : withAttemptedAccount(limits, account)
}

function withAttemptedAccount(
  limits: ProviderRateLimits,
  account: InactiveClaudeAccount
): ProviderRateLimits {
  if (account.managedAuthRuntime === 'wsl' && !account.wslDistro) {
    return limits
  }
  const attemptedAccount =
    account.managedAuthRuntime === 'wsl'
      ? { accountId: account.id, runtime: 'wsl' as const, wslDistro: account.wslDistro ?? null }
      : {
          // The reserved key is System default's, which has no saved id.
          accountId: account.id === HOST_SYSTEM_DEFAULT_USAGE_IDS.claude ? null : account.id,
          runtime: 'host' as const,
          wslDistro: null
        }
  return { ...limits, usageMetadata: { ...limits.usageMetadata, attemptedAccount } }
}

async function readInactiveClaudeAccountUsage(
  account: InactiveClaudeAccount,
  options: ClaudeManagedAccountUsageOptions
): Promise<ProviderRateLimits> {
  if (account.managedAuthRuntime !== 'wsl') {
    // Covered accounts share System Default usage and launch routing.
    const authPreparation = getClaudeProfileRouter()?.accountUsagePreparation(account.id)
    return authPreparation ? readLogin(authPreparation, options) : signInAgain()
  }
  const distro = account.wslDistro
  const router = getClaudeWslProfileRouter()
  if (!distro || !router) {
    return signInAgain()
  }
  // A stopped distro can block UNC reads for minutes and strand the sequential inactive-account loop.
  const guestRoot = toWindowsWslPath('/', distro)
  // A list still naming a stopping distro must not let the reads below boot it.
  if (await blockedWslDistroForPath(guestRoot)) {
    return claudeUsageUnavailable()
  }
  if (options.signal?.aborted) {
    return claudeUsageUnavailable()
  }
  const requireRunning = requireRunningForReads(distro)
  const ac = new AbortController()
  const onAbort = () => ac.abort()
  options.signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(onAbort, INACTIVE_WSL_READ_TIMEOUT_MS)
  timer.unref?.()
  try {
    const read = router
      .accountUsagePreparation(distro, account.id, async () => {
        await requireRunning()
        ac.signal.throwIfAborted()
      })
      .then((a) =>
        ac.signal.aborted
          ? claudeUsageUnavailable()
          : readLogin(a, { ...options, signal: ac.signal })
      )
      .catch(claudeUsageUnavailable)
    return await new Promise<ProviderRateLimits>((res) => {
      const done = () => res(claudeUsageUnavailable())
      ac.signal.addEventListener('abort', done, { once: true })
      void read.then((r) => (ac.signal.removeEventListener('abort', done), res(r)))
    })
  } finally {
    void (clearTimeout(timer), options.signal?.removeEventListener('abort', onAbort))
  }
}

type SharedReadMeta = { outcome?: ClaudeUsageAdmissionOutcome; retryAtMs?: number }
const sharedReadOutcomes = new WeakMap<Promise<ProviderRateLimits>, SharedReadMeta>()

function aliasAdmissionOutcome(
  outcome: ClaudeUsageAdmissionOutcome | undefined
): ClaudeUsageAdmissionOutcome {
  return outcome === 'cached-auth-or-400-hold' || outcome === 'cached-429-hold'
    ? outcome
    : 'coalesced'
}

/** Accounts that resolve to the same home are one login, so they share one read. */
function readLogin(
  authPreparation: ClaudeRuntimeAuthPreparation,
  options: ClaudeManagedAccountUsageOptions
): Promise<ProviderRateLimits> {
  const shared = options.readsByHome?.get(authPreparation.configDir)
  if (shared) {
    return shared.then((limits) => {
      const meta = sharedReadOutcomes.get(shared)
      options.onAdmissionOutcome?.(aliasAdmissionOutcome(meta?.outcome), meta?.retryAtMs)
      return limits
    })
  }
  const meta: SharedReadMeta = {}
  const read = fetchActiveClaudeRateLimits({
    signal: options.signal,
    authPreparation,
    explicit: options.explicit === true,
    requestedAt: options.requestedAt,
    paceBeforeDispatch: options.paceBeforeDispatch,
    shouldCancelBeforeSend: options.shouldCancelBeforeSend,
    shouldSkipBackgroundSend: options.shouldSkipBackgroundSend,
    onFreshDenial: options.onFreshDenial,
    onAdmissionOutcome: (outcome, retryAtMs) => {
      meta.outcome = outcome
      meta.retryAtMs = retryAtMs
      options.onAdmissionOutcome?.(outcome, retryAtMs)
    },
    networkProxySettings: options.networkProxySettings
  })
  sharedReadOutcomes.set(read, meta)
  options.readsByHome?.set(authPreparation.configDir, read)
  return read
}

function signInAgain(): ProviderRateLimits {
  return makeClaudeUsageResult('error', 'Sign in again to use this account.', {
    failureKind: 'missing-credentials',
    attemptedSources: []
  })
}

const INACTIVE_WSL_READ_TIMEOUT_MS = 10_000

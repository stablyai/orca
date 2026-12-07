import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import {
  readOwnerAccounts,
  subscribeOwnerAccounts
} from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { useAppStore } from '@/store/index'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { RateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  type AutomaticAccountSwitchProvider
} from '../../../../shared/settings/host-owned-settings'

const NOOP_UNSUBSCRIBE = (): void => undefined
const localClaudeEvidenceCache = new WeakMap<readonly ClaudeManagedAccount[], boolean>()
let pendingLocalClaudeRead: {
  roster: readonly ClaudeManagedAccount[]
  promise: Promise<boolean>
} | null = null

export function isAutomaticAccountSwitchProvider(
  agent: string
): agent is AutomaticAccountSwitchProvider {
  return AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.some((entry) => entry === agent)
}

export function hasMultipleSwitchableClaudeAccounts(
  accounts:
    | readonly { managedAuthRuntime?: 'host' | 'wsl'; needsSignIn?: true }[]
    | null
    | undefined
): boolean {
  if (!accounts) {
    return false
  }
  let count = 0
  for (const account of accounts) {
    if (account.managedAuthRuntime !== 'wsl' && !account.needsSignIn && ++count >= 2) {
      return true
    }
  }
  return false
}

export function hasMultipleSwitchableCodexAccounts(
  accounts: readonly { managedHomeRuntime?: 'host' | 'wsl' }[] | null | undefined
): boolean {
  if (!accounts) {
    return false
  }
  let count = 0
  for (const account of accounts) {
    if (account.managedHomeRuntime !== 'wsl' && ++count >= 2) {
      return true
    }
  }
  return false
}

export function hasMultipleSwitchableAccountsFromSnapshot(
  snapshot: ProviderAccountsSnapshot | null | undefined,
  provider?: AutomaticAccountSwitchProvider
): boolean {
  if (!snapshot) {
    return false
  }
  const claude =
    !snapshot.failedProviders?.includes('claude') &&
    hasMultipleSwitchableClaudeAccounts(snapshot.claude.accounts)
  const codex =
    !snapshot.failedProviders?.includes('codex') &&
    hasMultipleSwitchableCodexAccounts(snapshot.codex.accounts)
  if (provider === 'claude') {
    return claude
  }
  if (provider === 'codex') {
    return codex
  }
  return provider === undefined && (claude || codex)
}

export function hasMultipleSwitchableAntigravityFromRateLimits(
  rateLimits:
    | Pick<RateLimitState, 'antigravity' | 'antigravityTarget' | 'antigravityAccounts'>
    | null
    | undefined
): boolean {
  return (
    rateLimits !== null &&
    rateLimits !== undefined &&
    rateLimits.antigravityTarget?.runtime !== 'wsl' &&
    !rateLimits.antigravity?.usageMetadata?.unverifiableOwner &&
    (rateLimits.antigravityAccounts?.length ?? 0) >= 2
  )
}

/** Resolves whether a local Claude roster has 2+ signed-in host accounts, cached per roster reference. */
export function readLocalClaudeSwitchableEvidence(
  roster: readonly ClaudeManagedAccount[]
): Promise<boolean> {
  if (!hasMultipleSwitchableClaudeAccounts(roster)) {
    return Promise.resolve(false)
  }
  const cached = localClaudeEvidenceCache.get(roster)
  if (cached !== undefined) {
    return Promise.resolve(cached)
  }
  if (pendingLocalClaudeRead?.roster === roster) {
    return pendingLocalClaudeRead.promise
  }
  const promise = window.api.claudeAccounts.list().then((state) => {
    const proven = hasMultipleSwitchableClaudeAccounts(state.accounts)
    localClaudeEvidenceCache.set(roster, proven)
    return proven
  })
  const entry = { roster, promise }
  pendingLocalClaudeRead = entry
  const clear = (): void => {
    if (pendingLocalClaudeRead === entry) {
      pendingLocalClaudeRead = null
    }
  }
  void promise.then(clear, clear)
  return promise
}

/** True once existing account lists prove 2+ switchable saved accounts for `provider` (or any switching agent). */
export function useSwitchableAccountEvidence({
  enabled,
  target,
  provider,
  ownerAccounts,
  rateLimits
}: {
  enabled: boolean
  target: RuntimeClientTarget
  provider?: AutomaticAccountSwitchProvider
  ownerAccounts?: ProviderAccountsSnapshot | null
  rateLimits?: RateLimitState | null
}): boolean {
  const isLocal = target.kind === 'local'
  const environmentId = isLocal ? null : target.environmentId
  const localClaudeAccounts = useAppStore((s) =>
    enabled && isLocal && (provider === undefined || provider === 'claude')
      ? s.settings?.claudeManagedAccounts
      : undefined
  )
  const localCodexAccounts = useAppStore((s) =>
    enabled && isLocal && (provider === undefined || provider === 'codex')
      ? s.settings?.codexManagedAccounts
      : undefined
  )
  const localRateLimits = useAppStore((s) =>
    enabled &&
    isLocal &&
    rateLimits === undefined &&
    (provider === undefined || provider === 'antigravity')
      ? s.rateLimits
      : null
  )
  const subscribeRemote = useCallback(
    (listener: () => void) =>
      enabled && environmentId && ownerAccounts === undefined
        ? subscribeOwnerAccounts(environmentId, listener)
        : NOOP_UNSUBSCRIBE,
    [enabled, environmentId, ownerAccounts]
  )
  const readRemote = useCallback(
    () => (enabled && environmentId && ownerAccounts === undefined ? readOwnerAccounts(environmentId) : null),
    [enabled, environmentId, ownerAccounts]
  )
  const remoteOwnerState = useSyncExternalStore(subscribeRemote, readRemote, readRemote)

  const [loadedClaude, setLoadedClaude] = useState<{
    roster: readonly ClaudeManagedAccount[]
    proven: boolean
  } | null>(null)

  const localAntigravityProven =
    enabled &&
    isLocal &&
    (provider === undefined || provider === 'antigravity') &&
    hasMultipleSwitchableAntigravityFromRateLimits(rateLimits ?? localRateLimits)
  const localCodexProven =
    enabled &&
    isLocal &&
    (provider === undefined || provider === 'codex') &&
    hasMultipleSwitchableCodexAccounts(localCodexAccounts)
  const cachedLocalClaude =
    enabled && isLocal && localClaudeAccounts
      ? localClaudeEvidenceCache.get(localClaudeAccounts)
      : undefined
  const shouldFetchLocalClaude =
    enabled &&
    isLocal &&
    (provider === undefined || provider === 'claude') &&
    !localAntigravityProven &&
    !localCodexProven &&
    cachedLocalClaude === undefined &&
    localClaudeAccounts !== undefined &&
    hasMultipleSwitchableClaudeAccounts(localClaudeAccounts)

  useEffect(() => {
    if (!shouldFetchLocalClaude || !localClaudeAccounts) {
      return
    }
    let cancelled = false
    void readLocalClaudeSwitchableEvidence(localClaudeAccounts)
      .then((proven) => {
        if (!cancelled) {
          setLoadedClaude({ roster: localClaudeAccounts, proven })
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [shouldFetchLocalClaude, localClaudeAccounts])

  if (!enabled) {
    return false
  }
  if (!isLocal) {
    const remoteSnapshot = ownerAccounts ?? remoteOwnerState?.snapshot ?? null
    const remoteRates = rateLimits ?? remoteSnapshot?.rateLimits
    if (provider === 'antigravity') {
      return hasMultipleSwitchableAntigravityFromRateLimits(remoteRates)
    }
    if (provider === 'claude' || provider === 'codex') {
      return hasMultipleSwitchableAccountsFromSnapshot(remoteSnapshot, provider)
    }
    return (
      hasMultipleSwitchableAntigravityFromRateLimits(remoteRates) ||
      hasMultipleSwitchableAccountsFromSnapshot(remoteSnapshot)
    )
  }
  if (localAntigravityProven || localCodexProven) {
    return true
  }
  if (provider === 'codex' || provider === 'antigravity') {
    return false
  }
  if (cachedLocalClaude !== undefined) {
    return cachedLocalClaude
  }
  return loadedClaude?.roster === localClaudeAccounts && loadedClaude.proven
}

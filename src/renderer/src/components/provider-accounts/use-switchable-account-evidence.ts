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

const NOOP = (): void => undefined
let pendingClaude: { roster: readonly ClaudeManagedAccount[]; promise: Promise<boolean> } | null =
  null
const MAX_CLAUDE_EVIDENCE_ATTEMPTS = 2

export const isAutomaticAccountSwitchProvider = (
  agent: string
): agent is AutomaticAccountSwitchProvider =>
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.some((entry) => entry === agent)

function hasTwo<T>(items: readonly T[] | null | undefined, match: (item: T) => boolean): boolean {
  let count = 0
  for (const item of items ?? []) {
    if (match(item) && ++count >= 2) {
      return true
    }
  }
  return false
}

export const hasMultipleSwitchableClaudeAccounts = (
  accounts:
    | readonly { managedAuthRuntime?: 'host' | 'wsl'; needsSignIn?: true }[]
    | null
    | undefined
): boolean => hasTwo(accounts, (a) => a.managedAuthRuntime !== 'wsl' && !a.needsSignIn)

export const hasMultipleSwitchableCodexAccounts = (
  accounts: readonly { managedHomeRuntime?: 'host' | 'wsl' }[] | null | undefined
): boolean => hasTwo(accounts, (a) => a.managedHomeRuntime !== 'wsl')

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
  return provider === 'claude'
    ? claude
    : provider === 'codex'
      ? codex
      : provider === undefined && (claude || codex)
}

export function hasMultipleSwitchableAntigravityFromRateLimits(
  rateLimits:
    | Pick<RateLimitState, 'antigravity' | 'antigravityTarget' | 'antigravityAccounts'>
    | null
    | undefined
): boolean {
  return (
    rateLimits != null &&
    rateLimits.antigravityTarget?.runtime !== 'wsl' &&
    !rateLimits.antigravity?.usageMetadata?.unverifiableOwner &&
    (rateLimits.antigravityAccounts?.length ?? 0) >= 2
  )
}

/** Resolves whether a local Claude roster currently has 2+ signed-in host accounts. */
export function readLocalClaudeSwitchableEvidence(
  roster: readonly ClaudeManagedAccount[]
): Promise<boolean> {
  if (!hasMultipleSwitchableClaudeAccounts(roster)) {
    return Promise.resolve(false)
  }
  if (pendingClaude?.roster === roster) {
    return pendingClaude.promise
  }
  const promise = window.api.claudeAccounts.list().then((state) => {
    return hasMultipleSwitchableClaudeAccounts(state.accounts)
  })
  const entry = { roster, promise }
  pendingClaude = entry
  const clear = (): void => {
    if (pendingClaude === entry) {
      pendingClaude = null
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
        : NOOP,
    [enabled, environmentId, ownerAccounts]
  )
  const readRemote = useCallback(
    () =>
      enabled && environmentId && ownerAccounts === undefined
        ? readOwnerAccounts(environmentId)
        : null,
    [enabled, environmentId, ownerAccounts]
  )
  const remoteOwnerState = useSyncExternalStore(subscribeRemote, readRemote, readRemote)
  const [loadedClaude, setLoadedClaude] = useState<{
    roster: readonly ClaudeManagedAccount[]
    proven: boolean
  } | null>(null)
  const [claudeEvidenceAttempt, setClaudeEvidenceAttempt] = useState(0)

  const effectiveLocalRates = rateLimits ?? localRateLimits
  const localAntigravityProven =
    enabled &&
    isLocal &&
    (provider === undefined || provider === 'antigravity') &&
    hasMultipleSwitchableAntigravityFromRateLimits(effectiveLocalRates)
  const localCodexProven =
    enabled &&
    isLocal &&
    (provider === undefined || provider === 'codex') &&
    hasMultipleSwitchableCodexAccounts(localCodexAccounts)
  const shouldFetchLocalClaude =
    enabled &&
    isLocal &&
    (provider === undefined || provider === 'claude') &&
    !localAntigravityProven &&
    !localCodexProven &&
    claudeEvidenceAttempt < MAX_CLAUDE_EVIDENCE_ATTEMPTS &&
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
      .catch(() => {
        if (!cancelled) {
          setClaudeEvidenceAttempt((attempt) => attempt + 1)
        }
      })
    return () => {
      cancelled = true
    }
  }, [shouldFetchLocalClaude, localClaudeAccounts, claudeEvidenceAttempt])

  if (!enabled) {
    return false
  }
  if (!isLocal) {
    const remoteSnapshot = ownerAccounts ?? remoteOwnerState?.snapshot ?? null
    const remoteRates = rateLimits ?? remoteSnapshot?.rateLimits
    return provider === 'antigravity'
      ? hasMultipleSwitchableAntigravityFromRateLimits(remoteRates)
      : provider === 'claude' || provider === 'codex'
        ? hasMultipleSwitchableAccountsFromSnapshot(remoteSnapshot, provider)
        : hasMultipleSwitchableAntigravityFromRateLimits(remoteRates) ||
          hasMultipleSwitchableAccountsFromSnapshot(remoteSnapshot)
  }
  if (localAntigravityProven || localCodexProven) {
    return true
  }
  if (provider === 'codex' || provider === 'antigravity') {
    return false
  }
  return loadedClaude !== null && loadedClaude.roster === localClaudeAccounts && loadedClaude.proven
}

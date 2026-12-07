import { useEffect, useState } from 'react'
import { readOwnerAccounts } from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import {
  fetchProviderAccountsSnapshot,
  getProviderAccountsOwnerKey,
  type ProviderAccountsSnapshot
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { callAntigravityAccounts } from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { useAppStore } from '@/store/index'
import type { RateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  type AutomaticAccountSwitchProvider
} from '../../../../shared/settings/host-owned-settings'

const HOST_ANTIGRAVITY_TARGET = { runtime: 'host' as const }

export function isAutomaticAccountSwitchProvider(
  agent: string
): agent is AutomaticAccountSwitchProvider {
  return AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.some((entry) => entry === agent)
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
    snapshot.claude.accounts.filter((a) => a.managedAuthRuntime !== 'wsl' && !a.needsSignIn)
      .length >= 2
  const codex =
    !snapshot.failedProviders?.includes('codex') &&
    snapshot.codex.accounts.filter((a) => a.managedHomeRuntime !== 'wsl').length >= 2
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
  const localRateLimits = useAppStore((s) =>
    enabled && target.kind === 'local' && rateLimits === undefined ? s.rateLimits : null
  )
  const localRosterStamp = useAppStore((s) => {
    if (!enabled || target.kind !== 'local') {
      return ''
    }
    if (provider === 'antigravity') {
      return (s.rateLimits.antigravityAccounts ?? []).map((a) => a.accountId).join(',')
    }
    const claude =
      provider !== 'codex'
        ? (s.settings?.claudeManagedAccounts ?? [])
            .map((a) => `${a.id}:${a.lastAuthenticatedAt}`)
            .join(',')
        : ''
    const codex =
      provider !== 'claude'
        ? (s.settings?.codexManagedAccounts ?? [])
            .map((a) => `${a.id}:${a.lastAuthenticatedAt}`)
            .join(',')
        : ''
    return `${claude}|${codex}`
  })

  const effectiveRateLimits = rateLimits ?? localRateLimits
  const remoteSnapshot =
    target.kind === 'environment'
      ? (ownerAccounts ?? readOwnerAccounts(target.environmentId)?.snapshot ?? null)
      : null
  const antigravityProven =
    (provider === undefined || provider === 'antigravity') &&
    hasMultipleSwitchableAntigravityFromRateLimits(
      effectiveRateLimits ?? remoteSnapshot?.rateLimits
    )
  const remoteSnapshotProven =
    target.kind === 'environment' &&
    hasMultipleSwitchableAccountsFromSnapshot(remoteSnapshot, provider)

  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const requestKey = `${getProviderAccountsOwnerKey(target)}:${provider ?? 'any'}:${localRosterStamp}`
  const [loaded, setLoaded] = useState<{ key: string; proven: boolean } | null>(null)
  const shouldFetch =
    enabled &&
    (provider === 'antigravity'
      ? true
      : provider === undefined
        ? target.kind === 'local' && !antigravityProven
        : target.kind === 'local' || remoteSnapshot === null)

  useEffect(() => {
    if (!shouldFetch) {
      return
    }
    let cancelled = false
    const requestTarget: RuntimeClientTarget =
      environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }
    if (provider === 'antigravity') {
      void callAntigravityAccounts(requestTarget, HOST_ANTIGRAVITY_TARGET, 'List')
        .then((state) => {
          if (!cancelled) {
            setLoaded({ key: requestKey, proven: state.accounts.length >= 2 })
          }
        })
        .catch(() => undefined)
    } else {
      void fetchProviderAccountsSnapshot(requestTarget)
        .then((snapshot) => {
          if (!cancelled) {
            setLoaded({
              key: requestKey,
              proven: hasMultipleSwitchableAccountsFromSnapshot(snapshot, provider)
            })
          }
        })
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
  }, [shouldFetch, environmentId, provider, requestKey])

  if (!enabled) {
    return false
  }
  if (provider === 'antigravity') {
    return loaded?.key === requestKey ? loaded.proven : antigravityProven
  }
  if (antigravityProven || remoteSnapshotProven) {
    return true
  }
  return loaded?.key === requestKey && loaded.proven
}

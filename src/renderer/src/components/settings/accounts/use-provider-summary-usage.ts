import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  readWslAntigravityOwnerUsage,
  requestWslAntigravityOwnerUsage,
  subscribeWslAntigravityOwnerUsage,
  wslAntigravityOwnerKey,
  type WslAntigravityUsageEntry
} from '@/runtime/provider-accounts/observations/wsl-antigravity-owner-usage-store'
import { useAgyAccountList } from '@/runtime/provider-accounts/sign-in/agy-account-list-store'
import { isAntigravityDistroTarget } from '@/components/status-bar/usage/use-wsl-antigravity-owner-usage'
import { isSameRateLimitTarget } from './use-accounts-pane-roster'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

export function useProviderSummaryUsage(
  accountRuntime: AccountsPaneSectionModel['accountRuntime'],
  isRemoteAccountScope: boolean,
  remoteRateLimits: RateLimitState | null
) {
  const localAgy = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.antigravity)
  const localAgyTarget = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.antigravityTarget)
  const localAgyUsage = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.antigravityAccounts)
  const localAgyReads = useAppStoreKey(
    'rateLimits',
    (rateLimits) => rateLimits.inactiveAntigravityReads
  )
  const geminiUsage = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.gemini)
  const openCodeUsage = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.opencodeGo)
  const openCodeConfigured = useAppStoreKey(
    'rateLimits',
    (rateLimits) => rateLimits.opencodeGoApiKeyConfigured
  )
  const isWslSection = !isRemoteAccountScope && accountRuntime.runtime === 'wsl'
  // Only the local WSL path reads the list snapshot (to resolve a default distro).
  const listOwner: RuntimeClientTarget = { kind: 'local' }
  const { state: agyListState } = useAgyAccountList(
    listOwner,
    isWslSection
      ? { runtime: 'wsl', wslDistro: accountRuntime.wslDistro ?? null }
      : { runtime: 'host' },
    { follow: false, quiet: true }
  )
  // A default-distro section resolves through the same list snapshot the WSL read uses.
  const resolvedDistro = isWslSection
    ? accountRuntime.wslDistro?.trim() || agyListState?.resolvedWslDistro?.trim() || null
    : null
  const isLiveDistro = resolvedDistro
    ? isAntigravityDistroTarget(
        { antigravity: localAgy, antigravityTarget: localAgyTarget },
        resolvedDistro
      )
    : false
  const targetedKey =
    resolvedDistro && !isLiveDistro ? wslAntigravityOwnerKey(resolvedDistro) : null
  const subscribeTargeted = useCallback(
    (listener: () => void) =>
      targetedKey ? subscribeWslAntigravityOwnerUsage(targetedKey, listener) : () => undefined,
    [targetedKey]
  )
  const readTargeted = useCallback(
    (): WslAntigravityUsageEntry | null =>
      targetedKey ? readWslAntigravityOwnerUsage(targetedKey) : null,
    [targetedKey]
  )
  const targetedEntry = useSyncExternalStore(subscribeTargeted, readTargeted, readTargeted)
  useEffect(() => {
    if (resolvedDistro && targetedKey) {
      void requestWslAntigravityOwnerUsage(resolvedDistro).catch(() => {})
    }
  }, [resolvedDistro, targetedKey])
  const targetedReading =
    targetedKey && targetedEntry?.usage.kind === 'read' ? targetedEntry.usage.reading : null
  const agyTarget = isRemoteAccountScope ? remoteRateLimits?.antigravityTarget : localAgyTarget
  // Raw target equality misses default-vs-named WSL spellings of the same lane; the live
  // predicate already resolves default provenance, so a live distro lane always matches.
  const matchesAgyRuntime =
    isSameRateLimitTarget(agyTarget ?? { runtime: 'host', wslDistro: null }, {
      runtime: accountRuntime.runtime,
      wslDistro: accountRuntime.wslDistro ?? null
    }) ||
    (isWslSection && isLiveDistro)
  return {
    credentials: {
      geminiUsage: accountRuntime.runtime === 'host' ? geminiUsage : null,
      openCodeUsage: isRemoteAccountScope ? remoteRateLimits?.opencodeGo : openCodeUsage,
      openCodeConfigured: isRemoteAccountScope
        ? remoteRateLimits?.opencodeGoApiKeyConfigured
        : openCodeConfigured
    },
    antigravity: {
      limits: targetedKey
        ? targetedReading
        : matchesAgyRuntime
          ? isRemoteAccountScope
            ? remoteRateLimits?.antigravity
            : localAgy
          : null,
      accountUsage: targetedKey
        ? (targetedEntry?.accounts ?? [])
        : matchesAgyRuntime
          ? isRemoteAccountScope
            ? remoteRateLimits?.antigravityAccounts
            : localAgyUsage
          : undefined,
      inactiveReads: targetedKey
        ? undefined
        : matchesAgyRuntime
          ? isRemoteAccountScope
            ? remoteRateLimits?.inactiveAntigravityReads
            : localAgyReads
          : undefined
    }
  }
}

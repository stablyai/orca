import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isWslAntigravitySwitchRetryPending,
  readWslAntigravityOwnerUsage,
  requestWslAntigravityOwnerUsage,
  subscribeWslAntigravityOwnerUsage,
  wslAntigravityOwnerKey,
  type WslAntigravityUsageEntry
} from '@/runtime/provider-accounts/observations/wsl-antigravity-owner-usage-store'
import {
  isHostAntigravitySwitchRetryPending,
  readHostAntigravityTarget,
  requestHostAntigravityTarget,
  subscribeHostAntigravityTarget,
  type HostAntigravityTargetEntry
} from '@/runtime/provider-accounts/sign-in/refresh-antigravity-usage'
import { useAgyAccountList } from '@/runtime/provider-accounts/sign-in/use-agy-account-list'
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
  // A switched targeted read stays pending until its bounded store retry expiry; re-request
  // then even without a status-bar consumer, mirroring the status-bar lane.
  const targetedRetryAt =
    targetedEntry && isWslAntigravitySwitchRetryPending(targetedEntry)
      ? targetedEntry.expiresAt
      : Infinity
  useEffect(() => {
    if (!resolvedDistro || !targetedKey || !Number.isFinite(targetedRetryAt)) {
      return
    }
    const delay = Math.max(0, targetedRetryAt - Date.now()) + 50
    const timer = setTimeout(() => {
      void requestWslAntigravityOwnerUsage(resolvedDistro).catch(() => {})
    }, delay)
    return () => clearTimeout(timer)
  }, [resolvedDistro, targetedKey, targetedRetryAt])
  // An absent live target means the global lane on both sides (hook and refresh alike).
  const isHostTargeted =
    !isRemoteAccountScope &&
    accountRuntime.runtime === 'host' &&
    localAgyTarget !== undefined &&
    localAgyTarget.runtime !== 'host'
  const subscribeHost = useCallback(
    (listener: () => void) =>
      isHostTargeted ? subscribeHostAntigravityTarget(listener) : () => undefined,
    [isHostTargeted]
  )
  const readHost = useCallback(
    (): HostAntigravityTargetEntry | null => (isHostTargeted ? readHostAntigravityTarget() : null),
    [isHostTargeted]
  )
  const hostEntry = useSyncExternalStore(subscribeHost, readHost, readHost)
  // A switched host read is pending verification, not loaded: its reading stays hidden
  // and the retry-at effect below re-reads once its backoff expires.
  const hostEntryLoaded = hostEntry !== null && !isHostAntigravitySwitchRetryPending(hostEntry)
  const [hostRetryExhausted, setHostRetryExhausted] = useState(false)
  // Retries chain on settle: attempt N+1 is scheduled only after attempt N settles without
  // an entry, so one slow request cannot spend the whole budget joining itself. The
  // hostEntry dep matters: a failed switch-retry clears the pending entry without flipping
  // hostEntryLoaded, and only this rerun routes that settlement into the bounded chain.
  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- Cleanup clears the settle-chain timer that scheduleRetry re-arms.
  useEffect(() => {
    setHostRetryExhausted(false)
    if (!isHostTargeted) {
      return
    }
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    const hasLoadedEntry = (): boolean => {
      const entry = readHostAntigravityTarget()
      return entry !== null && !isHostAntigravitySwitchRetryPending(entry)
    }
    const hasPendingEntry = (): boolean =>
      isHostAntigravitySwitchRetryPending(readHostAntigravityTarget())
    const scheduleRetry = (): void => {
      if (cancelled || hasLoadedEntry() || hasPendingEntry()) {
        return
      }
      if (failures >= 3) {
        if (!hasLoadedEntry()) {
          setHostRetryExhausted(true)
        }
        return
      }
      const delay = [250, 1000, 4000][failures]
      failures += 1
      timer = setTimeout(run, delay)
    }
    const run = (): void => {
      void requestHostAntigravityTarget()
        .catch(() => {})
        .finally(() => {
          if (!cancelled && !hasLoadedEntry() && !hasPendingEntry()) {
            scheduleRetry()
          }
        })
    }
    run()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [isHostTargeted, hostEntryLoaded, hostEntry])
  // A switched host entry stays pending until its backoff expiry; re-request then even
  // when no forced refresh is in flight, mirroring the targeted WSL lane above.
  const hostRetryAt =
    hostEntry && isHostAntigravitySwitchRetryPending(hostEntry) ? hostEntry.expiresAt : Infinity
  useEffect(() => {
    if (!isHostTargeted || !Number.isFinite(hostRetryAt)) {
      return
    }
    const delay = Math.max(0, hostRetryAt - Date.now()) + 50
    const timer = setTimeout(() => {
      void requestHostAntigravityTarget().catch(() => {})
    }, delay)
    return () => clearTimeout(timer)
  }, [isHostTargeted, hostRetryAt])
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
      hostUsageError: isHostTargeted && !hostEntryLoaded && hostRetryExhausted,
      limits: targetedKey
        ? targetedReading
        : isHostTargeted
          ? (hostEntry?.reading ?? null)
          : matchesAgyRuntime
            ? isRemoteAccountScope
              ? remoteRateLimits?.antigravity
              : localAgy
            : null,
      accountUsage: targetedKey
        ? (targetedEntry?.accounts ?? [])
        : isHostTargeted
          ? (hostEntry?.accounts ?? [])
          : matchesAgyRuntime
            ? isRemoteAccountScope
              ? remoteRateLimits?.antigravityAccounts
              : localAgyUsage
            : undefined,
      inactiveReads:
        targetedKey || isHostTargeted
          ? undefined
          : matchesAgyRuntime
            ? isRemoteAccountScope
              ? remoteRateLimits?.inactiveAntigravityReads
              : localAgyReads
            : undefined
    }
  }
}

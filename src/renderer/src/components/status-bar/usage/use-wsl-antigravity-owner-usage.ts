import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { isOrcaWindowForegroundFocused } from '@/attention/orca-window-foreground-focus'
import {
  isWslAntigravitySwitchRetryPending,
  readWslAntigravityOwnerUsage,
  requestWslAntigravityOwnerUsage,
  subscribeWslAntigravityOwnerUsage,
  wslAntigravityOwnerKey,
  type WslAntigravityUsageEntry
} from '@/runtime/provider-accounts/observations/wsl-antigravity-owner-usage-store'
import { isTuiAgentEnabled } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type {
  AntigravityAccountUsage,
  RateLimitRuntimeTarget,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { useAppStore } from '../../../store/index'
import type { WslProviderState } from './wsl-owner-rate-limits'

const EXPIRY_SLACK_MS = 50

function isDistroTarget(target: RateLimitRuntimeTarget | undefined, distro: string): boolean {
  return target?.runtime === 'wsl' && target.wslDistro?.toLowerCase() === distro.toLowerCase()
}

function isAntigravityDistroTarget(local: RateLimitState, distro: string): boolean {
  if (isDistroTarget(local.antigravityTarget, distro)) {
    return true
  }
  // "Default distro" publishes wslDistro: null, so match the fetcher's resolved distro provenance.
  if (local.antigravityTarget?.runtime !== 'wsl' || local.antigravityTarget.wslDistro) {
    return false
  }
  const readingAccount = local.antigravity?.usageMetadata?.readingAccount
  if (
    readingAccount?.runtime === 'wsl' &&
    readingAccount.wslDistro?.toLowerCase() === distro.toLowerCase()
  ) {
    return true
  }
  const provenance = local.antigravity?.usageMetadata?.authProvenance?.toLowerCase()
  const prefix = `wsl:${distro.trim().toLowerCase()}`
  return provenance === prefix || Boolean(provenance?.startsWith(`${prefix}:`))
}

function useAntigravityEntry(key: string | null): WslAntigravityUsageEntry | null {
  const subscribe = useCallback(
    (listener: () => void) =>
      key ? subscribeWslAntigravityOwnerUsage(key, listener) : () => undefined,
    [key]
  )
  const read = useCallback(() => readWslAntigravityOwnerUsage(key), [key])
  return useSyncExternalStore(subscribe, read, read)
}

/** Isolated Antigravity lane for a focused WSL workspace host so slow agy probes never block Claude/Codex. */
export function useWslAntigravityOwnerUsage(
  distro: string | null,
  local: RateLimitState,
  active = true
): {
  provider: WslProviderState
  accounts: AntigravityAccountUsage[]
  triggerRefresh: () => Promise<void>
} {
  const enabled = useAppStore(
    (s) =>
      active &&
      s.statusBarVisible !== false &&
      isTuiAgentEnabled('antigravity', s.settings?.disabledTuiAgents) &&
      (s.statusBarItems ? s.statusBarItems.includes('antigravity') : true)
  )
  const live = distro !== null && isAntigravityDistroTarget(local, distro)
  const key = distro && !live && enabled ? wslAntigravityOwnerKey(distro) : null
  const entry = useAntigravityEntry(key)

  useEffect(() => {
    if (!distro || !key) {
      return
    }
    const read = (): void => void requestWslAntigravityOwnerUsage(distro)
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') {
        read()
      }
    }
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
      read()
    }
    window.addEventListener('focus', read)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('focus', read)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [distro, key])

  const lastLocalRef = useRef(local)
  useEffect(() => {
    if (local === lastLocalRef.current) {
      return
    }
    lastLocalRef.current = local
    if (distro && key && isOrcaWindowForegroundFocused()) {
      void requestWslAntigravityOwnerUsage(distro)
    }
  }, [distro, key, local])

  const retryAt = isWslAntigravitySwitchRetryPending(entry)
    ? (entry?.expiresAt ?? Infinity)
    : Infinity
  useEffect(() => {
    if (!distro || !key || !Number.isFinite(retryAt)) {
      return
    }
    const delay = Math.max(0, retryAt - Date.now()) + EXPIRY_SLACK_MS
    const reread = (): void => {
      if (isOrcaWindowForegroundFocused()) {
        void requestWslAntigravityOwnerUsage(distro)
      }
    }
    const timer = setTimeout(reread, delay)
    return () => clearTimeout(timer)
  }, [distro, key, retryAt])

  const provider = useMemo<WslProviderState>(
    () =>
      live
        ? { kind: 'value', reading: local.antigravity }
        : !enabled
          ? { kind: 'value', reading: null }
          : !entry || entry.usage.kind === 'pending'
            ? { kind: 'pending' }
            : entry.usage.kind === 'failed'
              ? { kind: 'failed', reason: entry.usage.reason }
              : { kind: 'value', reading: entry.usage.reading },
    [live, local.antigravity, enabled, entry]
  )

  const accounts = useMemo(
    () => (live ? (local.antigravityAccounts ?? []) : enabled ? (entry?.accounts ?? []) : []),
    [live, local.antigravityAccounts, enabled, entry]
  )

  const triggerRefresh = useCallback((): Promise<void> => {
    if (!distro || !enabled) {
      return Promise.resolve()
    }
    if (live) {
      return Promise.resolve(window.api.rateLimits.refreshAntigravity?.())
        .then(() => undefined)
        .catch(() => {})
    }
    if (key) {
      return requestWslAntigravityOwnerUsage(distro, true).catch(() => {})
    }
    return Promise.resolve()
  }, [distro, live, enabled, key])

  return { provider, accounts, triggerRefresh }
}

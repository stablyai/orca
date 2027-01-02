import { useEffect, useState } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { watchProviderAccounts } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type { RateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { hasExhaustedUsageWindow } from '../../status-bar/usage/usage-row-actions'

/** The host is still reading Codex; its state is about to change again. */
export const CODEX_RESET_AUTHORITY_READING = 'reading'

/** True when live Codex rate-limit telemetry is loaded (`status === 'ok'`) and no usage window is exhausted. */
export function isCodexQuotaReplenished(
  rateLimits: RateLimitState | null | undefined,
  agentName?: string
): boolean {
  if (agentName && !agentName.toLowerCase().includes('codex')) {
    return false
  }
  const codex = rateLimits?.codex
  if (!codex || codex.status !== 'ok') {
    return false
  }
  return !hasExhaustedUsageWindow(codex)
}

/** Reactive local-store check for whether Codex quota has been replenished. */
export function useCodexQuotaReplenished(agentName?: string): boolean {
  return useAppStoreFields(['rateLimits'], (s) => isCodexQuotaReplenished(s.rateLimits, agentName))
}

/** What the host's reset offer is built from; timestamps and other providers are left out. */
function codexResetAuthorityKey(
  rateLimits: RateLimitState | null | undefined,
  selectedAccountId: string | null | undefined
): string {
  if (rateLimits?.codex?.status === 'fetching') {
    return CODEX_RESET_AUTHORITY_READING
  }
  const credits = rateLimits?.codex?.rateLimitResetCredits
  return [
    rateLimits?.codexTarget.runtime,
    rateLimits?.codexTarget.wslDistro,
    rateLimits?.codex?.status,
    credits?.availableCount,
    credits?.nextExpiresAt,
    rateLimits?.codex ? hasExhaustedUsageWindow(rateLimits.codex) : false,
    selectedAccountId
  ].join('|')
}

/** The chat host's Codex reset authority, observed only while `watching`; null otherwise. */
export function useNativeChatUsageResetAuthority(
  target: RuntimeClientTarget,
  watching: boolean
): string | null {
  const local = useAppStoreFields(['rateLimits', 'settings'], (s) =>
    watching && target.kind === 'local'
      ? codexResetAuthorityKey(
          s.rateLimits,
          s.settings?.activeCodexManagedAccountIdsByRuntime?.host ??
            s.settings?.activeCodexManagedAccountId
        )
      : null
  )
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const [remote, setRemote] = useState<{ environmentId: string; key: string } | null>(null)
  useEffect(() => {
    if (!watching || environmentId === null) {
      return
    }
    // The paired host's accounts stream carries its rate limits and selection as they change.
    const watcher = watchProviderAccounts(
      { kind: 'environment', environmentId },
      {
        onSnapshot: (snapshot) =>
          setRemote({
            environmentId,
            key: codexResetAuthorityKey(
              snapshot.rateLimits,
              snapshot.codex.activeAccountIdsByRuntime?.host ?? snapshot.codex.activeAccountId
            )
          }),
        // Losing the stream leaves the card as it is; Retry still reads the host directly.
        onError: () => {}
      }
    )
    return () => watcher.close()
  }, [environmentId, watching])
  if (!watching) {
    return null
  }
  return target.kind === 'local'
    ? local
    : remote?.environmentId === environmentId
      ? remote.key
      : null
}

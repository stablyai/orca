import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { profileUsageCapability } from '../providers/antigravity/antigravity-profile-usage'
import { hasReachedAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import { ANTIGRAVITY_MIN_INACTIVE_USAGE_VERSION } from '../providers/antigravity/antigravity-inactive-account-usage'
import {
  antigravityCommandName,
  supportsInactiveAntigravityUsageOnPlatform
} from '../providers/antigravity/antigravity-usage-command'
import { prepareHostAntigravityRunner } from '../providers/antigravity/antigravity-usage-host-program'
import { INACTIVE_FETCH_DEBOUNCE_MS, MIN_REFETCH_MS } from './service-types'

export const isWithinReadFloor = (
  storedUpdatedAt: number | null,
  lastReadAt: number | undefined,
  force: boolean,
  now: number
): boolean => {
  const latest = Math.max(
    storedUpdatedAt !== null && storedUpdatedAt <= now ? storedUpdatedAt : Number.NEGATIVE_INFINITY,
    lastReadAt ?? Number.NEGATIVE_INFINITY
  )
  return now - latest >= 0 && now - latest < (force ? INACTIVE_FETCH_DEBOUNCE_MS : MIN_REFETCH_MS)
}

export async function prepareInactiveRunner(
  host: { networkProxySettings: () => NetworkProxySettings | undefined },
  signal: AbortSignal,
  isCancelled: () => boolean,
  onVersionRejected?: (status: 'old-agy' | 'failed') => void
) {
  if (!supportsInactiveAntigravityUsageOnPlatform()) {
    return null
  }
  const runner = await prepareHostAntigravityRunner(antigravityCommandName(), {
    networkProxySettings: host.networkProxySettings(),
    signal
  })
  if (!runner || !supportsInactiveAntigravityUsageOnPlatform(runner.platform) || isCancelled()) {
    return null
  }
  if (agyProfileRoutingEnabled()) {
    const capability = await profileUsageCapability(runner, signal)
    if (isCancelled()) {
      return null
    }
    if (!capability) {
      onVersionRejected?.('old-agy')
      return null
    }
    return { ...runner, verifiedVersion: capability.version }
  }
  const version = await runner.verifyVersion()
  if (isCancelled()) {
    return null
  }
  if (
    !version?.supported ||
    !hasReachedAppVersion(version.version, ANTIGRAVITY_MIN_INACTIVE_USAGE_VERSION)
  ) {
    onVersionRejected?.(version?.version ? 'old-agy' : 'failed')
    return null
  }
  return isCancelled() ? null : { ...runner, verifiedVersion: version.version }
}

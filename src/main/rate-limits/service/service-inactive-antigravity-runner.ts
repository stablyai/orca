import { hasReachedAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import {
  ANTIGRAVITY_MIN_INACTIVE_USAGE_VERSION,
  ANTIGRAVITY_MIN_LOGGED_USAGE_VERSION
} from '../providers/antigravity/antigravity-inactive-account-usage'
import {
  antigravityCommandName,
  supportsInactiveAntigravityUsageOnPlatform
} from '../providers/antigravity/antigravity-usage-command'
import { prepareHostAntigravityRunner } from '../providers/antigravity/antigravity-usage-host-program'
import type { AntigravityUsageProxySettings } from '../providers/antigravity/antigravity-usage-proxy-env'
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
  host: { networkProxySettings: () => AntigravityUsageProxySettings | undefined },
  signal: AbortSignal,
  isCancelled: () => boolean,
  switchCheck: boolean,
  onVersionRejected?: (status: 'old-agy' | 'failed') => void
) {
  const runner = await prepareHostAntigravityRunner(antigravityCommandName(), {
    networkProxySettings: host.networkProxySettings(),
    signal
  })
  if (
    !runner ||
    !supportsInactiveAntigravityUsageOnPlatform(runner.platform, switchCheck) ||
    isCancelled()
  ) {
    return null
  }
  const version = await runner.verifyVersion()
  if (isCancelled()) {
    return null
  }
  if (
    !version?.supported ||
    !hasReachedAppVersion(
      version.version,
      runner.platform === 'linux'
        ? ANTIGRAVITY_MIN_INACTIVE_USAGE_VERSION
        : ANTIGRAVITY_MIN_LOGGED_USAGE_VERSION
    )
  ) {
    onVersionRejected?.(version?.version ? 'old-agy' : 'failed')
    return null
  }
  return isCancelled() ? null : { ...runner, switchCheck, verifiedVersion: version.version }
}

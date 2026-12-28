import { RetiredMacPrimaryBlockedError } from '../../executable-host/macos/macos-retired-primary'
import {
  cleanupFailedDaemonAdoption,
  releaseDaemonAdoptionLease
} from '../../launch/daemon-endpoint-adoption'
import type { DaemonSpawner } from '../../launch/daemon-spawner'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { disposeProviderSubscriptionsOnly, type DaemonProvider } from './daemon-provider-routing'
import { rememberAbandonedDaemonSpawner } from './daemon-provider-lazy-init'

/** A vetoed quit or a confirmed restart retries the other failures; an installed provider would end that. */
export const mayAdoptOlderDaemonsAfter = (error: unknown, launchSignal: AbortSignal): boolean =>
  !launchSignal.aborted && !(error instanceof RetiredMacPrimaryBlockedError)

/** Callers act on why the daemon did not start, so a failed adoption after it is only logged. */
export function startErrorBehind(error: unknown, startError: unknown): unknown {
  if (error !== startError) {
    console.warn('[daemon] Could not adopt older terminal daemons:', error)
  }
  return startError
}

/** Lets go of everything an init opened but did not install. */
export async function releaseUninstalledDaemons(
  opened: {
    spawner: DaemonSpawner
    current: DaemonPtyAdapter | null
    legacy: DaemonPtyAdapter[]
    routed: DaemonProvider | undefined
    retained: ReadonlySet<DaemonClient>
  },
  shouldKill: () => boolean
): Promise<void> {
  const { spawner, current, legacy, routed, retained } = opened
  retained.forEach((client) => client.disconnect())
  if (routed) {
    disposeProviderSubscriptionsOnly(routed)
  }
  try {
    if (current) {
      await cleanupFailedDaemonAdoption(spawner, current, legacy)
    } else {
      releaseDaemonAdoptionLease(spawner.getHandle())
    }
  } finally {
    if (shouldKill()) {
      await spawner.shutdown({ ownedOnly: true }).catch(() => {})
    } else {
      rememberAbandonedDaemonSpawner(spawner)
    }
  }
}

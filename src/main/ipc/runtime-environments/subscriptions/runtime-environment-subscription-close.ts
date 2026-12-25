import { environmentsReaching } from '../../../../shared/remote-runtime/pairing/paired-teammate-views'
import { shouldRouteSubscriptionBySupport } from '../requests/runtime-environment-support-routing'
import type { PendingRuntimeSubscription } from './runtime-environment-subscription-setup'

/**
 * Closes streams left on sockets to the address a server moved from; their windows open them again.
 * The control connection carries the others over itself.
 */
export function closeStreamsLeftBehind(
  kept: readonly Map<string, PendingRuntimeSubscription>[],
  environmentId: string,
  which: 'terminals' | 'all'
): void {
  for (const id of environmentsReaching(environmentId)) {
    for (const subscriptions of kept) {
      closeSubscriptions(
        subscriptions,
        id,
        ({ method, ownSocket }) =>
          method === 'terminal.multiplex' ||
          (which === 'all' && (ownSocket ?? !shouldRouteSubscriptionBySupport(method)))
      )
    }
  }
}

/** Closes a server's streams, or only some of them, and tells their windows. */
export function closeSubscriptions(
  subscriptions: Map<string, PendingRuntimeSubscription>,
  environmentId: string,
  matches: (subscription: PendingRuntimeSubscription) => boolean = () => true
): number {
  let closed = 0
  // Removed runtimes must release terminal/browser sockets before renderer teardown.
  for (const [subscriptionId, subscription] of subscriptions) {
    if (subscription.environmentId !== environmentId || !matches(subscription)) {
      continue
    }
    closed += 1
    subscriptions.delete(subscriptionId)
    // Isolate close and notification failures so neither strands this environment's sibling subscriptions.
    try {
      subscription.close()
    } catch (error) {
      console.warn('[runtime-environments] subscription close failed during retirement:', error)
    }
    try {
      // Shared-control logical close does not call back.
      subscription.notifyClosed()
    } catch (error) {
      console.warn('[runtime-environments] subscription close notice failed:', error)
    }
  }
  return closed
}

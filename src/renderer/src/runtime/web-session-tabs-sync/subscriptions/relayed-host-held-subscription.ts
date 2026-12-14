// A relayed WSL host its machine stopped idle refuses session.tabs.subscribe. Retried on backoff,
// the stream logged "subscription failed" every 30 s for as long as the host slept. Held instead:
// no call while it sleeps (nothing here wakes it, E9), and one subscribe once it is listed awake.
import { holdUntilRelayedHostFollowable } from '../../hosts/relayed-wsl-hosts/relayed-wsl-host-follow-hold'
import type { WindowVisibilitySubscriptionSpec } from '../../rpc/subscriptions/window-visibility-subscription-parking'

/** `spec`, its subscribe held while `environmentId` is a relayed WSL host that may not be followed. */
export function holdWhileRelayedHostAsleep(
  environmentId: string,
  spec: WindowVisibilitySubscriptionSpec
): WindowVisibilitySubscriptionSpec {
  return {
    ...spec,
    subscribe: (isCurrent, context) => {
      let stopped = false
      let inner: { unsubscribe: () => void } | null = null
      // Unsubscribing releases the hold, so this runs only for a stream still wanted.
      const release = holdUntilRelayedHostFollowable(environmentId, () => {
        void Promise.resolve()
          .then(() => spec.subscribe(isCurrent, context))
          .then(
            (handle) => {
              if (stopped) {
                // Released while it was on its way: drop it, as the parking drops a late handle.
                try {
                  handle.unsubscribe()
                } catch (error) {
                  spec.onUnsubscribeError?.(error)
                }
              } else {
                inner = handle
              }
            },
            (error: unknown) => {
              if (!stopped && isCurrent()) {
                spec.onSubscribeError?.(error)
                // Back on the parking's backoff, as a failed subscribe would be.
                context.ended()
              }
            }
          )
      })
      if (!release) {
        return spec.subscribe(isCurrent, context)
      }
      // Established as far as the parking knows: it neither retries nor counts a failure.
      return Promise.resolve({
        unsubscribe: () => {
          stopped = true
          release()
          inner?.unsubscribe()
          inner = null
        }
      })
    }
  }
}

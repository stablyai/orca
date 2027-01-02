// A relayed WSL host its machine stopped idle refuses a passive session.tabs.subscribe. Retried on
// backoff, the stream logged "subscription failed" every 30 s for as long as the host slept. Held
// instead: no call while it sleeps (nothing automatic wakes it), and one subscribe once it is
// listed awake. A subscribe a person's act opens carries their wake (subscribeRuntimeEnvironment),
// so it is never held: opening a workspace on a sleeping host still wakes it.
// A shared agent's host that takes no tab streams (older, or its owner is leaving) is held the same way,
// a person's act or not: nothing they do here changes its answer.
// Resumes on the next list that names it awake: a wake relists until its machine relays to it, and
// a regained contact relists too. If those reads all fail, it waits for the next list.
import { holdUntilRelayedHostFollowable } from '../../hosts/relayed-wsl-hosts/relayed-wsl-host-follow-hold'
import { holdUntilSharedBotHostFollowable } from '../../hosts/shared-bot-hosts/shared-bot-host-follow-hold'
import { hasRecentUserGestureFor } from '../../rpc/calls/runtime-rpc-background-read'
import type { WindowVisibilitySubscriptionSpec } from '../../rpc/subscriptions/window-visibility-subscription-parking'

/** `spec`, its subscribe held while `environmentId` is a host that would only refuse it. */
export function holdWhileHostRefuses(
  environmentId: string,
  spec: WindowVisibilitySubscriptionSpec
): WindowVisibilitySubscriptionSpec {
  return {
    ...spec,
    subscribe: (isCurrent, context) => {
      let stopped = false
      let inner: { unsubscribe: () => void } | null = null
      const resume = (): void => {
        void Promise.resolve()
          .then(() =>
            // Released between the wake and this tick: send nothing.
            stopped ? null : spec.subscribe(isCurrent, context)
          )
          .then(
            (handle) => {
              if (!handle) {
                return
              }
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
      }
      const release =
        holdUntilSharedBotHostFollowable(environmentId, resume) ??
        // A person's act: the subscribe carries their wake, as the same check there decides.
        (hasRecentUserGestureFor(environmentId)
          ? null
          : holdUntilRelayedHostFollowable(environmentId, resume))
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

import { defineStreamingMethod } from '../../core'
import type { AccountsSnapshot } from '../../../agent-session/environment/runtime-account-controller'
import {
  ACCOUNT_USAGE_UPDATES_CLIENT_CAPABILITY,
  applyAccountUsageUpdates,
  setAccountUsageUpdate,
  type AccountUsageUpdate
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'

// Same-millisecond subscriptions must not evict each other's cleanup.
let accountsSubscriptionSeq = 0

// Stream rate-limit polls and account switches to mobile without reopening the screen.
export const ACCOUNT_SUBSCRIPTION_METHOD = defineStreamingMethod({
  name: 'accounts.subscribe',
  permission: 'workspace',
  params: null,
  handler: async (_params, { runtime, connectionId, signal, caller, clientCapabilities }, emit) => {
    if (signal?.aborted) {
      return
    }
    const stopped = Promise.withResolvers<void>()
    let active = true
    let ready = false
    let rosterRevision = 0
    let latest: AccountsSnapshot | undefined
    const startupUpdates = new Map<string, AccountUsageUpdate>()
    const sendsUpdates = clientCapabilities?.includes(ACCOUNT_USAGE_UPDATES_CLIENT_CAPABILITY)
    const rosterVersion = () => (sendsUpdates ? { rosterRevision: ++rosterRevision } : {})
    const unsubscribe = runtime.onAccountsChanged(
      (snapshot) => {
        startupUpdates.clear()
        if (!ready || !sendsUpdates) {
          latest = snapshot
        }
        if (ready) {
          emit({ type: 'snapshot', snapshot, ...rosterVersion() })
        }
      },
      (updates, legacy) => {
        const delivered = sendsUpdates ? updates : legacy
        if (!delivered.length) {
          return
        }
        if (!ready) {
          for (const update of delivered) {
            setAccountUsageUpdate(startupUpdates, update)
          }
        } else if (sendsUpdates) {
          emit({ type: 'usageDelta', rosterRevision, updates: delivered })
        } else if (latest) {
          latest = { ...latest, rateLimits: applyAccountUsageUpdates(latest.rateLimits, delivered) }
          emit({ type: 'snapshot', snapshot: latest })
        }
      }
    )
    // A paired client watching keeps polls running without a window; the host's own renderer follows window focus.
    const releaseUsageViewer =
      caller?.kind === 'paired-device' ? runtime.getUsageRateLimits()?.addUsageViewer() : undefined

    // Key cleanup by socket plus sequence so sibling sockets and concurrent subscribes cannot evict each other.
    const seq = ++accountsSubscriptionSeq
    const subscriptionId = `accounts-${connectionId ?? 'inproc'}-${seq}`
    const release = (): void => runtime.cleanupSubscription(subscriptionId)
    runtime.registerSubscriptionCleanup(
      subscriptionId,
      () => {
        active = false
        signal?.removeEventListener('abort', release)
        unsubscribe()
        releaseUsageViewer?.()
        stopped.resolve()
      },
      connectionId
    )

    try {
      if (signal?.aborted) {
        release()
      } else {
        signal?.addEventListener('abort', release, { once: true })
        // Publish a snapshot immediately, then refresh stale data; reconnect must not force repeated provider fetches.
        const snapshot = await runtime.getAccountsStreamSnapshot()
        if (active && !signal?.aborted) {
          latest ??= snapshot
          if (startupUpdates.size > 0) {
            latest = {
              ...latest,
              rateLimits: applyAccountUsageUpdates(latest.rateLimits, [...startupUpdates.values()])
            }
            startupUpdates.clear()
          }
          emit({ type: 'ready', subscriptionId, snapshot: latest, ...rosterVersion() })
          ready = true
          if (sendsUpdates) {
            latest = undefined
          }
          void runtime.refreshAccountsForMobileSubscriber()
        }
      }
      await stopped.promise
      emit({ type: 'end' })
    } finally {
      release()
    }
  }
})

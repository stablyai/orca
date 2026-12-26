import { defineStreamingMethod, type RpcContext } from '../../core'
import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from '../../../../../shared/agent-accounts/automatic-switch-providers'
import {
  normalizePausedAccounts,
  samePausedAccountIds,
  type PausedAccounts
} from '../../../../../shared/settings/paused-accounts'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { AccountsSnapshot } from '../../../agent-session/environment/runtime-account-services'
import type { RuntimeAccountsStreamSnapshot } from '../../../agent-session/environment/runtime-account-snapshot'
import {
  ACCOUNT_USAGE_UPDATES_CLIENT_CAPABILITY,
  applyAccountUsageUpdates,
  setAccountUsageUpdate,
  type AccountUsageUpdate
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'

type SwitchingSnapshot = { automaticAccountSwitching: true; pausedAccounts: PausedAccounts }

function getSwitchingStore(runtime: RpcContext['runtime']) {
  try {
    return typeof runtime.requireStore === 'function' ? runtime.requireStore() : undefined
  } catch {
    return undefined
  }
}

function readSwitching(
  settings?: Pick<GlobalSettings, 'automaticAccountSwitching' | 'pausedAccounts'>
): SwitchingSnapshot | null {
  return settings?.automaticAccountSwitching === true
    ? {
        automaticAccountSwitching: true,
        pausedAccounts: normalizePausedAccounts(settings.pausedAccounts)
      }
    : null
}

// Same-millisecond subscriptions must not evict each other's cleanup.
let accountsSubscriptionSeq = 0

// Stream rate-limit polls and account switches to mobile without reopening the screen.
export const ACCOUNT_SUBSCRIPTION_METHOD = defineStreamingMethod({
  name: 'accounts.subscribe',
  permission: 'workspace',
  share: 'not-shared',
  params: null,
  handler: async (_params, context, emit) => {
    const { runtime, connectionId, signal, caller, clientCapabilities, clientKind } = context
    if (signal?.aborted) {
      return
    }
    const stopped = Promise.withResolvers<void>()
    let active = true
    let ready = false
    let rosterRevision = 0
    let deltaRosterReady = false
    let pluginUsageProviders: AccountsSnapshot['pluginUsageProviders']
    const withPluginUsage = (snapshot: AccountsSnapshot) =>
      pluginUsageProviders ? { ...snapshot, pluginUsageProviders } : snapshot
    let latest: AccountsSnapshot | undefined
    let startupBase: RuntimeAccountsStreamSnapshot | undefined
    const startupUpdates = new Map<string, AccountUsageUpdate & { revision: number }>()
    const rateLimits = runtime.getUsageRateLimits()
    let startupGeneration: string | undefined
    const selectionGeneration = () => rateLimits?.getAccountRefreshGenerations().join(':')
    let latestGeneration: string | undefined
    let latestUsageRevision = -1
    const supportsUpdates = clientCapabilities?.includes(ACCOUNT_USAGE_UPDATES_CLIENT_CAPABILITY)
    const deltaEnabled = () => rateLimits?.accountUsageDeltasEnabled() === true
    const rosterVersion = () => {
      deltaRosterReady = supportsUpdates === true && deltaEnabled()
      return deltaRosterReady ? { rosterRevision: ++rosterRevision } : {}
    }
    const unsubscribe = runtime.onAccountsChanged(
      (base) => {
        const { snapshot } = base
        if (!ready) {
          startupBase = base
          return
        }
        latestGeneration = base.generations.join(':')
        latestUsageRevision = base.usageRevision
        latest = snapshot
        emit({ type: 'snapshot', snapshot: withPluginUsage(snapshot), ...rosterVersion() })
      },
      (updates, legacy, usageRevision) => {
        if (!deltaEnabled()) {
          return
        }
        const delivered = supportsUpdates ? updates : legacy
        if (!delivered.length) {
          return
        }
        const generation = selectionGeneration()
        if (!ready) {
          if (startupGeneration !== generation) {
            startupGeneration = generation
            startupUpdates.clear()
          }
          for (const update of delivered) {
            setAccountUsageUpdate(startupUpdates, { ...update, revision: usageRevision })
          }
        } else if (generation === latestGeneration && usageRevision > latestUsageRevision) {
          latestUsageRevision = usageRevision
          if (deltaRosterReady) {
            emit({ type: 'usageDelta', rosterRevision, updates: delivered })
          } else if (latest) {
            latest = {
              ...latest,
              rateLimits: applyAccountUsageUpdates(latest.rateLimits, delivered)
            }
            emit({ type: 'snapshot', snapshot: withPluginUsage(latest), ...rosterVersion() })
          }
        }
      },
      clientKind === 'mobile'
        ? undefined
        : (readings) => {
            pluginUsageProviders = readings
            if (active && ready) {
              emit({ type: 'pluginUsage', pluginUsageProviders })
            }
          }
    )
    // A paired client watching keeps polls running without a window; the host's own renderer follows window focus.
    const releaseUsageViewer =
      caller?.kind === 'paired-device' ? rateLimits?.addUsageViewer() : undefined

    // Key cleanup by socket plus sequence so sibling sockets and concurrent subscribes cannot evict each other.
    const seq = ++accountsSubscriptionSeq
    const subscriptionId = `accounts-${connectionId ?? 'inproc'}-${seq}`
    const release = (): void => runtime.cleanupSubscription(subscriptionId)
    let unsubscribeSwitching: (() => void) | undefined
    runtime.registerSubscriptionCleanup(
      subscriptionId,
      () => {
        active = false
        signal?.removeEventListener('abort', release)
        unsubscribe()
        unsubscribeSwitching?.()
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
        const initial = await runtime.getAccountsStreamSnapshot()
        if (active && !signal?.aborted) {
          const generation = selectionGeneration()
          const base =
            startupBase && (!deltaEnabled() || startupBase.generations.join(':') === generation)
              ? startupBase
              : initial
          latestGeneration = base.generations.join(':')
          latestUsageRevision = base.usageRevision
          latest = base.snapshot
          if (deltaEnabled() && startupGeneration === latestGeneration) {
            const laterUsage = [...startupUpdates.values()].filter(
              (update) => update.revision > base.usageRevision
            )
            latest = {
              ...latest,
              rateLimits: applyAccountUsageUpdates(latest.rateLimits, laterUsage)
            }
            for (const update of laterUsage) {
              latestUsageRevision = Math.max(latestUsageRevision, update.revision)
            }
          }
          startupBase = undefined
          startupUpdates.clear()
          const store = getSwitchingStore(runtime)
          let lastSent: SwitchingSnapshot | null = null
          unsubscribeSwitching = store?.onSettingsChanged?.((updates, settings) => {
            if (!active || !ready) {
              return
            }
            if (!('automaticAccountSwitching' in updates || 'pausedAccounts' in updates)) {
              return
            }
            const switching = readSwitching(settings)
            const previous = lastSent
            if (
              switching === previous ||
              (switching &&
                previous &&
                AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.every((provider) =>
                  samePausedAccountIds(
                    switching.pausedAccounts[provider],
                    previous.pausedAccounts[provider]
                  )
                ))
            ) {
              return
            }
            lastSent = switching
            emit({ type: 'switching', switching })
          })
          lastSent = readSwitching(store?.getSettings())
          emit({
            type: 'ready',
            subscriptionId,
            snapshot: withPluginUsage(latest),
            ...rosterVersion(),
            ...(lastSent ? { switching: lastSent } : {})
          })
          ready = true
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

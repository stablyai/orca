import { hasAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import type { AccountsSnapshot, RuntimeAccountServices } from './runtime-account-controller'
import {
  applyAccountUsageUpdates,
  setAccountUsageUpdate,
  type AccountUsageUpdate
} from '../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'

/** Republishes the account stream on usage, data-account and account-name changes. */
export function subscribeRuntimeAccountChanges(
  services: RuntimeAccountServices,
  snapshots: {
    stream: () => Promise<AccountsSnapshot>
    dataAccounts: () => Pick<AccountsSnapshot, 'opencode' | 'devin'>
  },
  listener: (snapshot: AccountsSnapshot) => void,
  onUsage?: (updates: AccountUsageUpdate[], legacy: AccountUsageUpdate[]) => void
): () => void {
  let active = true
  let revision = 0
  type SnapshotRead = {
    revision: number
    generations: readonly [number, number]
    usage?: AccountsSnapshot['rateLimits']
    laterUsage: Map<string, AccountUsageUpdate>
  }
  let reading: SnapshotRead | undefined
  let pending: SnapshotRead | undefined
  const publish = (usage?: AccountsSnapshot['rateLimits']) => {
    if (!active) {
      return
    }
    // Usage-only updates must not invalidate a completed roster read.
    if (!usage) {
      revision++
    }
    pending = {
      revision,
      generations: services.rateLimits.getAccountRefreshGenerations(),
      usage,
      laterUsage: new Map()
    }
    if (reading) {
      return
    }
    void (async () => {
      try {
        while (active && pending) {
          const change = pending
          pending = undefined
          reading = change
          try {
            const snapshot = change.usage
              ? {
                  ...snapshots.dataAccounts(),
                  claude: services.claudeAccounts.listAccounts(),
                  codex: await services.codexAccounts.listAccounts(),
                  rateLimits: change.usage
                }
              : await snapshots.stream()
            const currentGenerations = services.rateLimits.getAccountRefreshGenerations()
            if (
              active &&
              revision === change.revision &&
              change.generations.every(
                (generation, index) => generation === currentGenerations[index]
              )
            ) {
              listener(
                change.laterUsage.size > 0
                  ? {
                      ...snapshot,
                      rateLimits: applyAccountUsageUpdates(snapshot.rateLimits, [
                        ...change.laterUsage.values()
                      ])
                    }
                  : snapshot
              )
            }
          } catch (error) {
            console.warn('[accounts] Failed to publish account snapshot', error)
          }
        }
      } finally {
        reading = undefined
      }
    })()
  }
  const unsubscribeData = hasAppEnvironment()
    ? getManagedDataAccountService().onChanged(() => publish())
    : () => {}
  const unsubscribeUsage = services.rateLimits.onStateChange(publish)
  const unsubscribeLiveUsage = onUsage
    ? services.rateLimits.onUsageChange((updates, legacy) => {
        for (const update of updates) {
          if (reading?.usage) {
            setAccountUsageUpdate(reading.laterUsage, update)
          }
          if (pending?.usage) {
            setAccountUsageUpdate(pending.laterUsage, update)
          }
        }
        onUsage(updates, legacy)
      })
    : undefined
  // A rename changes no usage, so without this other clients would show the old name.
  const unsubscribeRenames = [services.claudeAccounts, services.codexAccounts].map((accounts) =>
    accounts.onAccountRenamed(() => publish())
  )
  return () => {
    active = false
    pending = undefined
    unsubscribeData()
    unsubscribeUsage()
    unsubscribeLiveUsage?.()
    unsubscribeRenames.forEach((unsubscribe) => unsubscribe())
  }
}

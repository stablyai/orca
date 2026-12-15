import type { UsageReadingEvent } from '../../../rate-limits/service/service-readings'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { hasAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import type { AccountsSnapshot, RuntimeAccountServices } from './runtime-account-services'
import type { RuntimeAccountsStreamSnapshot } from './runtime-account-snapshot'
import type { AccountStreamUsage } from '../../../rate-limits/service/service-publication'
import {
  applyAccountUsageUpdates,
  setAccountUsageUpdate,
  type AccountUsageUpdate
} from '../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'

/** Republishes the account stream on usage, data-account and account-name changes. */
export function subscribeRuntimeAccountChanges(
  services: RuntimeAccountServices,
  snapshots: {
    stream: () => Promise<RuntimeAccountsStreamSnapshot>
    dataAccounts: () => Pick<AccountsSnapshot, 'opencode' | 'devin'>
  },
  listener: (snapshot: RuntimeAccountsStreamSnapshot) => void,
  onUsage?: (updates: AccountUsageUpdate[], legacy: AccountUsageUpdate[], revision: number) => void
): () => void {
  let active = true
  let revision = 0
  type SnapshotRead = {
    revision: number
    generations: readonly [number, number]
    usage?: AccountStreamUsage
    laterUsage: Map<string, AccountUsageUpdate & { revision: number }>
  }
  let reading: SnapshotRead | undefined
  let pending: SnapshotRead | undefined
  const publish = (usage?: AccountStreamUsage) => {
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
            const read = change.usage
              ? {
                  snapshot: {
                    ...snapshots.dataAccounts(),
                    claude: await services.claudeAccounts.withSystemDefaultSignInStatus(
                      services.claudeAccounts.listAccounts()
                    ),
                    codex: await services.codexAccounts.listAccounts(),
                    rateLimits: change.usage.rateLimits
                  },
                  generations: change.generations,
                  usageRevision: change.usage.usageRevision
                }
              : await snapshots.stream()
            const currentGenerations = services.rateLimits.getAccountRefreshGenerations()
            if (
              active &&
              revision === change.revision &&
              (services.rateLimits.accountUsageDeltasEnabled()
                ? read.generations
                : change.generations
              ).every((generation, index) => generation === currentGenerations[index])
            ) {
              const laterUsage = [...change.laterUsage.values()].filter(
                (update) => update.revision > read.usageRevision
              )
              if (laterUsage.length) {
                read.snapshot.rateLimits = applyAccountUsageUpdates(
                  read.snapshot.rateLimits,
                  laterUsage
                )
                for (const update of laterUsage) {
                  read.usageRevision = Math.max(read.usageRevision, update.revision)
                }
              }
              listener(read)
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
    ? services.rateLimits.onUsageChange((updates, legacy, usageRevision) => {
        if (reading || pending) {
          for (const update of updates) {
            const buffered = { ...update, revision: usageRevision }
            if (reading) {
              setAccountUsageUpdate(reading.laterUsage, buffered)
            }
            if (pending) {
              setAccountUsageUpdate(pending.laterUsage, buffered)
            }
          }
        }
        onUsage(updates, legacy, usageRevision)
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

type UsageSub = { fn: (event: UsageReadingEvent) => void; unsub: () => void }
const relays = new WeakMap<object, { rl: RateLimitService | null; subs: Set<UsageSub> }>()
const relayFor = (o: object) =>
  relays.get(o) ?? relays.set(o, { rl: null, subs: new Set() }).get(o)!

export function attachOwnerRateLimits(owner: object, rl: RateLimitService): void {
  const relay = relayFor(owner)
  relay.rl = rl
  for (const s of relay.subs) {
    s.unsub()
    s.unsub = rl.onUsageEvent(s.fn)
  }
}

export function subscribeOwnerUsageEvents(
  owner: object,
  fn: (event: UsageReadingEvent) => void
): () => void {
  const relay = relayFor(owner)
  const sub: UsageSub = { fn, unsub: relay.rl ? relay.rl.onUsageEvent(fn) : () => {} }
  relay.subs.add(sub)
  return () => {
    sub.unsub()
    relay.subs.delete(sub)
  }
}

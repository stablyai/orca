import {
  getProviderRuntimeSessionGeneration,
  subscribeProviderRuntimeSessionGeneration
} from '@/runtime/hosts/observations/provider-runtime-context'
import {
  buildPrWatchSettingsPatch,
  type PrWatchSettings,
  type PrWatchSettingsPatch
} from '../../../../../shared/settings/pr-watch-settings'

type PrWatchPersist = (next: ReturnType<typeof buildPrWatchSettingsPatch>) => void | Promise<void>
type PrWatchJob = { next: ReturnType<typeof buildPrWatchSettingsPatch>; persist: PrWatchPersist }
type PrWatchQueueEntry = { inFlight: boolean; draft: PrWatchSettings; queued?: PrWatchJob }

const queues = new Map<number, PrWatchQueueEntry>()
const listeners = new Set<() => void>()
let generationSubscribed = false

const notify = (): void => listeners.forEach((fn) => fn())

export const subscribePrWatchQueue = (fn: () => void): (() => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export const getPrWatchQueueDraft = (generation: number): PrWatchSettings | undefined =>
  queues.get(generation)?.draft

const samePrWatch = (a: PrWatchSettings | undefined, b: PrWatchSettings): boolean =>
  Boolean(
    a &&
    a.mode === b.mode &&
    a.upgradeTipDismissed === b.upgradeTipDismissed &&
    a.migratedFromLegacyHide === b.migratedFromLegacyHide &&
    a.events.ciFailed === b.events.ciFailed &&
    a.events.ciPassed === b.events.ciPassed &&
    a.events.conflicts === b.events.conflicts &&
    a.events.humanComments === b.events.humanComments &&
    a.events.reviewBotComments === b.events.reviewBotComments &&
    a.events.mergedOrClosed === b.events.mergedOrClosed
  )

const flush = (key: number, q: PrWatchQueueEntry, job: PrWatchJob): void => {
  void Promise.resolve()
    .then(() => (getProviderRuntimeSessionGeneration() === key ? job.persist(job.next) : undefined))
    .catch(() => undefined)
    .finally(() => {
      const pending = getProviderRuntimeSessionGeneration() === key ? q.queued : undefined
      q.queued = undefined
      if (pending) {
        flush(key, q, pending)
        return
      }
      q.inFlight = false
      if (queues.get(key) === q) {
        queues.delete(key)
      }
      notify()
    })
}

/** Coalesces PR-watch updates per runtime session generation (1 in-flight + 1 latest pending slot). */
export function queuePrWatchUpdate(
  current: PrWatchSettings | undefined,
  patch: PrWatchSettingsPatch,
  persist: PrWatchPersist
): PrWatchSettings {
  if (!generationSubscribed) {
    generationSubscribed = true
    subscribeProviderRuntimeSessionGeneration(() => {
      const active = getProviderRuntimeSessionGeneration()
      for (const [k, entry] of queues) {
        if (k !== active) {
          entry.queued = undefined
        }
      }
    })
  }
  const key = getProviderRuntimeSessionGeneration()
  const existing = queues.get(key)
  const base = existing?.draft ?? current
  const next = buildPrWatchSettingsPatch(base, patch)
  if (samePrWatch(base, next.prWatch)) {
    return next.prWatch
  }
  if (existing?.inFlight) {
    existing.draft = next.prWatch
    existing.queued = { next, persist }
    notify()
    return next.prWatch
  }
  const q: PrWatchQueueEntry = { inFlight: true, draft: next.prWatch }
  queues.set(key, q)
  notify()
  flush(key, q, { next, persist })
  return next.prWatch
}

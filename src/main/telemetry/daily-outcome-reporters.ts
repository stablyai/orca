import type { Store } from '../persistence/loading-store/store'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { profileStateDatabaseFile } from '../../shared/orca-profiles/profile-state-storage-paths'
import { utcDayIndex } from '../../shared/telemetry/telemetry-day'
import { orchestrationReader } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import type { OrchestrationReads } from '../runtime/orchestration/db/reader-worker/orchestration-reader-protocol'
import { isDesktopProfileTelemetryOwner } from '../startup/profile-startup/desktop-profile-instance-lock'
import { isTelemetryEnabled, track } from './client'
import { isBeforeSharingResumed } from './consent'

const DAY_MS = 86_400_000
const READ_DEADLINE_MS = 3_000
const SAMPLE_RATE = 0.1 as const
type ReadName = 'orchestrationDailyOutcomes' | 'automationRunsDailyOutcomes'
type Cursor = 'orchestrationOutcomesDay' | 'automationRunsOutcomesDay'
type ClaimStore = Pick<Store, 'getSettings' | 'updateSettingsAndFlush'>
type Payload<K extends ReadName> = OrchestrationReads[K]['value']['payload'] & { sample_rate: 0.1 }
type Deps<K extends ReadName> = {
  store: ClaimStore
  readSnapshot?: (
    p: string,
    a: OrchestrationReads[K]['args'],
    s?: AbortSignal
  ) => Promise<OrchestrationReads[K]['value']>
  capture?: (payload: Payload<K>) => boolean
  isOwner?: () => boolean
  isEnabled?: () => boolean
  now?: () => number
  random?: () => number
}

function boundedRead<T>(run: (s: AbortSignal) => Promise<T>, caller?: AbortSignal): Promise<T> {
  const signal = caller
    ? AbortSignal.any([caller, AbortSignal.timeout(READ_DEADLINE_MS)])
    : AbortSignal.timeout(READ_DEADLINE_MS)
  if (signal.aborted) {
    return Promise.reject(signal.reason)
  }
  const pending = run(signal)
  void pending.catch(() => {})
  let onAbort: () => void
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([pending, aborted]).finally(() =>
    signal.removeEventListener('abort', onAbort)
  )
}

function createDailyRunner<K extends ReadName>(
  deps: Deps<K>,
  readName: K,
  field: Cursor,
  defaultCapture: (payload: Payload<K>) => boolean
) {
  const { store, now = Date.now, random = Math.random, capture = defaultCapture } = deps
  const isOwner = deps.isOwner ?? isDesktopProfileTelemetryOwner
  const isEnabled = deps.isEnabled ?? isTelemetryEnabled
  const read = deps.readSnapshot ?? ((p, a, s) => orchestrationReader().readFile(p, readName, a, s))
  let inFlight = false
  let suppressedDay: number | null = null
  const canCapture = (t: GlobalSettings['telemetry'] | undefined, u: string) =>
    Boolean(t) && isOwner() && isEnabled() && !isBeforeSharingResumed(t, u)
  const canClaim = (t: GlobalSettings['telemetry'] | undefined, d: number, u: string) =>
    canCapture(t, u) && (typeof t?.[field] !== 'number' || d > t[field])

  return async (
    signal: AbortSignal | undefined,
    getDbPath: () => string,
    buildArgs: (u: string, s: number, e: number) => OrchestrationReads[K]['args'] | null
  ): Promise<{ claim: Promise<void> } | undefined> => {
    const curDay = utcDayIndex(now())
    const day = curDay - 1
    const usageDay = new Date(day * DAY_MS).toISOString().slice(0, 10)
    const eligible =
      !inFlight &&
      !signal?.aborted &&
      day >= 0 &&
      suppressedDay !== day &&
      canClaim(store.getSettings().telemetry, day, usageDay)
    const args = eligible ? buildArgs(usageDay, day * DAY_MS, curDay * DAY_MS) : null
    if (!args) {
      return undefined
    }
    inFlight = true
    let payload: Payload<K> | undefined
    try {
      if (random() < SAMPLE_RATE) {
        const snap = await boundedRead((s) => read(getDbPath(), args, s), signal)
        if (signal?.aborted) {
          inFlight = false
          return undefined
        }
        if (!snap.empty) {
          payload = { ...snap.payload, sample_rate: SAMPLE_RATE }
        }
      }
    } catch {
      if (!signal?.aborted) {
        suppressedDay = day
      }
      inFlight = false
      return undefined
    }
    const claim = (async () => {
      let updated = false
      try {
        await store.updateSettingsAndFlush(
          {},
          {
            shouldUpdate: (cur) => !signal?.aborted && canClaim(cur.telemetry, day, usageDay),
            deriveUpdates: (cur) => {
              updated = true
              return { telemetry: { ...cur.telemetry!, [field]: day } }
            }
          }
        )
        if (
          updated &&
          payload &&
          !signal?.aborted &&
          canCapture(store.getSettings().telemetry, usageDay)
        ) {
          capture(payload)
        }
      } catch (error) {
        suppressedDay = day
        console.warn(`[telemetry] failed to claim ${field} for ${usageDay}`, error)
      } finally {
        inFlight = false
      }
    })()
    return { claim }
  }
}

export function createOrchestrationDailyOutcomeReporter(deps: Deps<'orchestrationDailyOutcomes'>) {
  const run = createDailyRunner(
    deps,
    'orchestrationDailyOutcomes',
    'orchestrationOutcomesDay',
    (p) => track('orchestration_outcomes_daily', p)
  )
  return async (dbPath: string | undefined, lastPrunedAt: number | null, signal?: AbortSignal) => {
    // Keep the claim write outside the wait that holds up pruning.
    await run(
      signal,
      () => dbPath ?? '',
      (usageDay, startMs, endMs) =>
        !dbPath || (lastPrunedAt !== null && lastPrunedAt >= endMs)
          ? null
          : {
              usageDay,
              windowStartIso: new Date(startMs).toISOString(),
              windowEndIso: new Date(endMs).toISOString(),
              includeWin32Claude: process.platform === 'win32'
            }
    )
  }
}

export function createAutomationRunsDailyOutcomeReporter(
  deps: Deps<'automationRunsDailyOutcomes'> & {
    store: ClaimStore & Pick<Store, 'getProfileStorageDirectory'>
  }
) {
  const run = createDailyRunner(
    deps,
    'automationRunsDailyOutcomes',
    'automationRunsOutcomesDay',
    (p) => track('automation_runs_daily', p)
  )
  return async (signal?: AbortSignal) => {
    const started = await run(
      signal,
      () => profileStateDatabaseFile(deps.store.getProfileStorageDirectory()),
      (usageDay, windowStartMs, windowEndMs) => ({ usageDay, windowStartMs, windowEndMs })
    )
    await started?.claim
  }
}

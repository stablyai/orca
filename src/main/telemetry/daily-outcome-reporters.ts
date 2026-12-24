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
type Payload<K extends ReadName> = OrchestrationReads[K]['value']['payload'] & {
  sample_rate: typeof SAMPLE_RATE
}

function boundedRead<T>(
  run: (signal: AbortSignal) => Promise<T>,
  caller?: AbortSignal
): Promise<T> {
  const signal = caller
    ? AbortSignal.any([caller, AbortSignal.timeout(READ_DEADLINE_MS)])
    : AbortSignal.timeout(READ_DEADLINE_MS)
  if (signal.aborted) {
    return Promise.reject(signal.reason)
  }
  let onAbort: () => void
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([run(signal), aborted]).finally(() =>
    signal.removeEventListener('abort', onAbort)
  )
}

function createDailyRunner<K extends ReadName>(
  store: ClaimStore,
  readName: K,
  field: Cursor,
  capture: (payload: Payload<K>) => boolean
) {
  let inFlight = false
  let suppressedDay: number | null = null
  const isEligible = (
    telemetry: GlobalSettings['telemetry'] | undefined,
    usageDay: string,
    day?: number
  ) =>
    Boolean(telemetry) &&
    isDesktopProfileTelemetryOwner() &&
    isTelemetryEnabled() &&
    !isBeforeSharingResumed(telemetry, usageDay) &&
    (day === undefined || typeof telemetry?.[field] !== 'number' || day > telemetry[field])

  return async (
    signal: AbortSignal | undefined,
    getDbPath: () => string,
    buildArgs: (
      usageDay: string,
      startMs: number,
      endMs: number
    ) => OrchestrationReads[K]['args'] | null
  ): Promise<{ claim: Promise<void> } | undefined> => {
    const curDay = utcDayIndex(Date.now())
    const day = curDay - 1
    const usageDay = new Date(day * DAY_MS).toISOString().slice(0, 10)
    const canStart =
      !inFlight &&
      !signal?.aborted &&
      day >= 0 &&
      suppressedDay !== day &&
      isEligible(store.getSettings().telemetry, usageDay, day)
    const args = canStart ? buildArgs(usageDay, day * DAY_MS, curDay * DAY_MS) : null
    if (!args) {
      return undefined
    }
    inFlight = true
    let payload: Payload<K> | undefined
    try {
      if (Math.random() < SAMPLE_RATE) {
        const snap = await boundedRead(
          (readSignal) => orchestrationReader().readFile(getDbPath(), readName, args, readSignal),
          signal
        )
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
            shouldUpdate: (cur) => !signal?.aborted && isEligible(cur.telemetry, usageDay, day),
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
          isEligible(store.getSettings().telemetry, usageDay)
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

export function createOrchestrationDailyOutcomeReporter(store: ClaimStore) {
  const run = createDailyRunner(
    store,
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
  store: ClaimStore & Pick<Store, 'getProfileStorageDirectory'>
) {
  const run = createDailyRunner(
    store,
    'automationRunsDailyOutcomes',
    'automationRunsOutcomesDay',
    (p) => track('automation_runs_daily', p)
  )
  return async (signal?: AbortSignal) => {
    const started = await run(
      signal,
      () => profileStateDatabaseFile(store.getProfileStorageDirectory()),
      (usageDay, windowStartMs, windowEndMs) => ({ usageDay, windowStartMs, windowEndMs })
    )
    await started?.claim
  }
}

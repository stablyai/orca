import type { Store } from '../persistence/loading-store/store'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { TelemetrySettings } from '#shared/telemetry/telemetry-settings-types'
import { profileStateDatabaseFile } from '#shared/orca-profiles/profile-state-storage-paths'
import { utcDayIndex } from '#shared/telemetry/telemetry-day'
import { orchestrationReader } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { isDesktopProfileTelemetryOwner } from '../startup/profile-startup/desktop-profile-instance-lock'
import { isTelemetryEnabled, track } from './client'
import { isBeforeSharingResumed } from './consent'
import {
  checkpointDailyUsage,
  consumeClaimedUsageDay,
  hasDirtyDailyUsage,
  nextDailyUsageCheckpointDelayMs,
  prunePersistedUsageDailyThroughDay,
  readYesterdayUsageDaily,
  setDailyUsageClaimInFlight,
  setDailyUsageDirtyListener
} from './daily-usage-rollup'

const DAY_MS = 86_400_000
const READ_DEADLINE_MS = 3_000
const SAMPLE_RATE = 0.1 as const
const MIDNIGHT_ROLLOVER_GRACE_MS = 1_000

type Cursor = 'orchestrationOutcomesDay' | 'automationRunsOutcomesDay' | 'usageDailyDay'
type ClaimStore = Pick<Store, 'getSettings' | 'updateSettingsAndFlush'>
type DailyReportOptions = {
  sampleRate?: number
  skipClaimWhenEmpty?: boolean
  deriveExtraUpdates?: (cur: TelemetrySettings, day: number) => Partial<TelemetrySettings>
  onClaimChange?: (day: number | null) => void
}

function dailyReport(store: ClaimStore, field: Cursor, options?: DailyReportOptions) {
  const sampleRate = options?.sampleRate ?? SAMPLE_RATE
  const skipClaimWhenEmpty = options?.skipClaimWhenEmpty === true
  let attemptedDay: number | undefined
  return async (
    signal: AbortSignal | undefined,
    read: (
      usageDay: string,
      deadline: AbortSignal,
      day: number
    ) => Promise<(() => void) | undefined>,
    lastPrunedAt?: number | null
  ) => {
    const day = utcDayIndex(Date.now()) - 1
    const end = (day + 1) * DAY_MS
    if (day < 0 || attemptedDay === day || (lastPrunedAt != null && lastPrunedAt >= end)) {
      return
    }
    const usageDay = new Date(day * DAY_MS).toISOString().slice(0, 10)
    const enabled = (settings: GlobalSettings) =>
      !signal?.aborted &&
      !!settings.telemetry &&
      isDesktopProfileTelemetryOwner() &&
      isTelemetryEnabled() &&
      !isBeforeSharingResumed(settings.telemetry, usageDay)
    const eligible = (settings: GlobalSettings) =>
      enabled(settings) && (settings.telemetry?.[field] ?? -1) < day
    if (!eligible(store.getSettings())) {
      return
    }
    attemptedDay = day
    let capture: (() => void) | undefined
    if (sampleRate >= 1 || Math.random() < sampleRate) {
      const timeout = AbortSignal.timeout(READ_DEADLINE_MS)
      const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
      try {
        capture = await Promise.race([
          read(usageDay, deadline, day),
          new Promise<never>((_, reject) => {
            deadline.addEventListener('abort', () => reject(deadline.reason), { once: true })
          })
        ])
        deadline.throwIfAborted()
      } catch {
        return
      }
    }
    if (skipClaimWhenEmpty && !capture) {
      return
    }
    async function claim() {
      let updated = false
      options?.onClaimChange?.(day)
      try {
        await store.updateSettingsAndFlush(
          {},
          {
            shouldUpdate: eligible,
            deriveUpdates: (cur) => {
              updated = true
              return {
                telemetry: {
                  ...cur.telemetry!,
                  ...options?.deriveExtraUpdates?.(cur.telemetry!, day),
                  [field]: day
                }
              }
            }
          }
        )
        if (updated && capture && enabled(store.getSettings())) {
          capture()
        }
      } catch (error) {
        console.warn(`[telemetry] failed to claim ${field} for ${usageDay}`, error)
      } finally {
        options?.onClaimChange?.(null)
      }
    }
    // Only the snapshot can delay pruning.
    if (field === 'orchestrationOutcomesDay') {
      void claim()
    } else {
      await claim()
    }
  }
}

export function createOrchestrationDailyOutcomeReporter(store: ClaimStore) {
  const report = dailyReport(store, 'orchestrationOutcomesDay')
  return async (dbPath: string | undefined, lastPrunedAt: number | null, signal?: AbortSignal) => {
    if (!dbPath) {
      return
    }
    await report(
      signal,
      async (usageDay, deadline) => {
        const { empty, payload } = await orchestrationReader().readFile(
          dbPath,
          'orchestrationDailyOutcomes',
          {
            usageDay,
            includeWin32Claude: process.platform === 'win32'
          },
          deadline
        )
        return empty
          ? undefined
          : () => track('orchestration_outcomes_daily', { ...payload, sample_rate: SAMPLE_RATE })
      },
      lastPrunedAt
    )
  }
}

export function createAutomationRunsDailyOutcomeReporter(
  store: ClaimStore & Pick<Store, 'getProfileStorageDirectory'>
) {
  const report = dailyReport(store, 'automationRunsOutcomesDay')
  return (signal?: AbortSignal) =>
    report(signal, async (usageDay, deadline) => {
      const path = profileStateDatabaseFile(store.getProfileStorageDirectory())
      const { empty, payload } = await orchestrationReader().readFile(
        path,
        'automationRunsDailyOutcomes',
        { usageDay },
        deadline
      )
      return empty
        ? undefined
        : () => track('automation_runs_daily', { ...payload, sample_rate: SAMPLE_RATE })
    })
}

export function createDailyUsageReporter(store: ClaimStore) {
  const report = dailyReport(store, 'usageDailyDay', {
    sampleRate: 1,
    skipClaimWhenEmpty: true,
    deriveExtraUpdates: prunePersistedUsageDailyThroughDay,
    onClaimChange: setDailyUsageClaimInFlight
  })
  return (signal?: AbortSignal) =>
    report(signal, async (_usageDay, _deadline, day) => {
      const snapshot = readYesterdayUsageDaily(store.getSettings(), day)
      return snapshot
        ? () => {
            if (
              store.getSettings().telemetry?.installId === snapshot.installId &&
              consumeClaimedUsageDay(snapshot.day, snapshot.installId)
            ) {
              track('usage_daily', snapshot.payload)
            }
          }
        : undefined
    })
}

export function startDailyUsageTelemetryScheduler(
  store: ClaimStore & Pick<Store, 'updateSettings'> & { isWritesFrozen?: () => boolean }
): () => void {
  const reportUsageDaily = createDailyUsageReporter(store)
  const controller = new AbortController()
  let stopped = false
  let inFlight = false
  let rerun = false
  let midnightTimer: ReturnType<typeof setTimeout> | null = null
  let checkpointTimer: ReturnType<typeof setTimeout> | null = null
  const arm = (delayMs: number, fn: () => void) => {
    const timer = setTimeout(fn, delayMs)
    timer.unref?.()
    return timer
  }
  const clearCheckpointTimer = (): void => {
    clearTimeout(checkpointTimer ?? undefined)
    checkpointTimer = null
  }
  const scheduleCheckpoint = (delayMs: number): void => {
    if (!stopped && !checkpointTimer && !inFlight) {
      checkpointTimer = arm(delayMs, () => {
        checkpointTimer = null
        void runPass()
      })
    }
  }
  const reconcileCheckpointTimer = (): void => {
    if (!stopped) {
      if (hasDirtyDailyUsage()) {
        scheduleCheckpoint(nextDailyUsageCheckpointDelayMs(Date.now(), true))
      } else {
        clearCheckpointTimer()
      }
    }
  }
  const runPass = async (): Promise<void> => {
    if (stopped || inFlight) {
      rerun = !stopped
      return
    }
    inFlight = true
    try {
      do {
        rerun = false
        await reportUsageDaily(controller.signal)
        if (!stopped) {
          checkpointDailyUsage(store)
        }
      } while (rerun && !stopped)
    } catch {
      // Daily telemetry scheduling must never disrupt the desktop main lifecycle.
    } finally {
      inFlight = false
      reconcileCheckpointTimer()
    }
  }
  const scheduleNextMidnight = (): void => {
    if (!stopped) {
      const now = Date.now()
      const delayMs = Math.max(
        MIDNIGHT_ROLLOVER_GRACE_MS,
        (utcDayIndex(now) + 1) * DAY_MS - now + MIDNIGHT_ROLLOVER_GRACE_MS
      )
      midnightTimer = arm(delayMs, () => {
        midnightTimer = null
        void runPass().finally(scheduleNextMidnight)
      })
    }
  }
  setDailyUsageDirtyListener(() => scheduleCheckpoint(nextDailyUsageCheckpointDelayMs()))
  scheduleNextMidnight()
  void Promise.resolve().then(runPass)
  return () => {
    stopped = true
    setDailyUsageDirtyListener(null)
    clearTimeout(midnightTimer ?? undefined)
    midnightTimer = null
    clearCheckpointTimer()
    controller.abort()
  }
}

import type { Store } from '../persistence/loading-store/store'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { profileStateDatabaseFile } from '../../shared/orca-profiles/profile-state-storage-paths'
import { utcDayIndex } from '../../shared/telemetry/telemetry-day'
import { orchestrationReader } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { isDesktopProfileTelemetryOwner } from '../startup/profile-startup/desktop-profile-instance-lock'
import { isTelemetryEnabled, track } from './client'
import { isBeforeSharingResumed } from './consent'

const DAY_MS = 86_400_000
const READ_DEADLINE_MS = 3_000
const SAMPLE_RATE = 0.1 as const

type Cursor = 'orchestrationOutcomesDay' | 'automationRunsOutcomesDay'
type ClaimStore = Pick<Store, 'getSettings' | 'updateSettingsAndFlush'>

function dailyReport(store: ClaimStore, field: Cursor) {
  let attemptedDay: number | undefined
  return async (
    signal: AbortSignal | undefined,
    read: (usageDay: string, deadline: AbortSignal) => Promise<(() => void) | undefined>,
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
    if (Math.random() < SAMPLE_RATE) {
      const timeout = AbortSignal.timeout(READ_DEADLINE_MS)
      const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
      try {
        capture = await Promise.race([
          read(usageDay, deadline),
          new Promise<never>((_, reject) => {
            deadline.addEventListener('abort', () => reject(deadline.reason), { once: true })
          })
        ])
        deadline.throwIfAborted()
      } catch {
        return
      }
    }
    async function claim() {
      let updated = false
      try {
        await store.updateSettingsAndFlush(
          {},
          {
            shouldUpdate: eligible,
            deriveUpdates: (cur) => {
              updated = true
              return { telemetry: { ...cur.telemetry!, [field]: day } }
            }
          }
        )
        if (updated && capture && enabled(store.getSettings())) {
          capture()
        }
      } catch (error) {
        console.warn(`[telemetry] failed to claim ${field} for ${usageDay}`, error)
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

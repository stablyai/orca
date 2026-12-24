import { join } from 'node:path'
import type { Store } from '../persistence/loading-store/store'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { utcDayIndex } from '../../shared/telemetry/telemetry-day'
import { orchestrationReader } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import type { OrchestrationReads } from '../runtime/orchestration/db/reader-worker/orchestration-reader-protocol'
import { isDesktopProfileTelemetryOwner } from '../startup/profile-startup/desktop-profile-instance-lock'
import { isTelemetryEnabled, track } from './client'
import { isBeforeSharingResumed } from './consent'

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
type ReadName = 'orchestrationDailyOutcomes' | 'automationRunsDailyOutcomes'
type Cursor = 'orchestrationOutcomesDay' | 'automationRunsOutcomesDay'
type ClaimStore = Pick<Store, 'getSettings' | 'updateSettingsAndFlush'>
type Target = { day: number; usageDay: string; startMs: number; endMs: number }
type Deps<K extends ReadName> = {
  store: ClaimStore
  readSnapshot?: (
    path: string,
    args: OrchestrationReads[K]['args'],
    signal?: AbortSignal
  ) => Promise<OrchestrationReads[K]['value']>
  capture?: (payload: OrchestrationReads[K]['value']['payload']) => boolean
  isOwner?: () => boolean
  isEnabled?: () => boolean
  now?: () => number
}

let claimChain = Promise.resolve()

function makeReporter<K extends ReadName, Extra>(
  deps: Deps<K>,
  readName: K,
  field: Cursor,
  defaultCapture: (payload: OrchestrationReads[K]['value']['payload']) => boolean,
  buildArgs: (t: Target, nowMs: number) => OrchestrationReads[K]['args'],
  awaitClaim: boolean,
  extraSkip?: (t: Target, extra: Extra) => boolean
) {
  const {
    isOwner = isDesktopProfileTelemetryOwner,
    isEnabled = isTelemetryEnabled,
    now = Date.now,
    capture = defaultCapture
  } = deps
  const read = deps.readSnapshot ?? ((p, a, s) => orchestrationReader().readFile(p, readName, a, s))
  let inFlight = false
  let suppressedDay: number | null = null
  const ok = (t: GlobalSettings['telemetry'] | undefined, day: number, usageDay: string) =>
    Boolean(t) &&
    isOwner() &&
    isEnabled() &&
    (typeof t?.[field] !== 'number' || day > t[field]!) &&
    !isBeforeSharingResumed(t, usageDay)

  return async (dbPath: string | null | undefined, extra: Extra, signal?: AbortSignal) => {
    const nowMs = now()
    const curDay = utcDayIndex(nowMs)
    const day = curDay - 1
    const usageDay = new Date(day * DAY_MS).toISOString().slice(0, 10)
    const t: Target = { day, usageDay, startMs: day * DAY_MS, endMs: curDay * DAY_MS }
    if (
      !dbPath ||
      inFlight ||
      signal?.aborted ||
      day < 0 ||
      suppressedDay === day ||
      !ok(deps.store.getSettings().telemetry, day, usageDay) ||
      extraSkip?.(t, extra)
    ) {
      return
    }
    inFlight = true
    let snap: OrchestrationReads[K]['value']
    try {
      snap = await read(dbPath, buildArgs(t, nowMs), signal)
    } catch {
      suppressedDay = day
      inFlight = false
      return
    }
    const op = async () => {
      let updated = false
      try {
        await deps.store.updateSettingsAndFlush(
          {},
          {
            shouldUpdate: (cur) => ok(cur.telemetry, t.day, t.usageDay),
            deriveUpdates: (cur) => {
              updated = true
              return { telemetry: { ...cur.telemetry!, [field]: t.day } }
            }
          }
        )
        if (updated && !snap.empty && isOwner() && isEnabled()) {
          capture(snap.payload)
        }
      } catch (error) {
        suppressedDay = t.day
        console.warn(`[telemetry] failed to claim ${field} for ${t.usageDay}`, error)
      }
    }
    const done = claimChain.then(op)
    claimChain = done
    const settled = done.finally(() => {
      inFlight = false
    })
    if (awaitClaim) {
      await settled
    }
  }
}

export function createOrchestrationDailyOutcomeReporter(
  deps: Deps<'orchestrationDailyOutcomes'> & { platform?: NodeJS.Platform }
) {
  return makeReporter(
    deps,
    'orchestrationDailyOutcomes',
    'orchestrationOutcomesDay',
    (p) => track('orchestration_outcomes_daily', p),
    (t, nowMs) => ({
      usageDay: t.usageDay,
      windowStartIso: new Date(t.startMs).toISOString(),
      windowEndIso: new Date(t.endMs).toISOString(),
      ageCutoffIso: new Date(nowMs - HOUR_MS).toISOString(),
      includeWin32Claude: (deps.platform ?? process.platform) === 'win32'
    }),
    false,
    (t, lastPrunedAt: number | null) => lastPrunedAt !== null && lastPrunedAt >= t.endMs
  )
}

export function createAutomationRunsDailyOutcomeReporter(
  deps: Deps<'automationRunsDailyOutcomes'> & {
    store: ClaimStore & Pick<Store, 'getProfileStorageDirectory'>
    getProfileDbPath?: () => string | null
  }
) {
  const run = makeReporter(
    deps,
    'automationRunsDailyOutcomes',
    'automationRunsOutcomesDay',
    (p) => track('automation_runs_daily', p),
    (t) => ({ usageDay: t.usageDay, windowStartMs: t.startMs, windowEndMs: t.endMs }),
    true
  )
  return (signal?: AbortSignal) =>
    run(
      deps.getProfileDbPath?.() ??
        join(deps.store.getProfileStorageDirectory(), 'profile-state.db'),
      undefined,
      signal
    )
}

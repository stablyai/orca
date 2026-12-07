import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  latestAutomationOccurrenceAtOrBefore,
  nextAutomationOccurrenceAfter
} from '../../shared/automations/scheduling/automation-schedule-occurrences'
import {
  automationScheduleSpreadMs,
  MAX_SCHEDULE_SPREAD_MS
} from '../../shared/automations/scheduling/automation-schedule-spread'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { earliestWslHostAutomationDue } from '../wsl/host-lifecycle/wsl-host-automation-wake'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { restartCatchUpDecision } from './dispatch/automation-restart-catch-up'
import { automationIsDue } from './automation-due-runs'
import { AutomationService } from './automation-service'

const HOUR_START = Date.UTC(2026, 11, 2, 15, 0, 0)
const DTSTART = Date.UTC(2026, 0, 1)

const hourlySpread = (id: string) =>
  automationScheduleSpreadMs(
    { id, rrule: 'FREQ=HOURLY;BYMINUTE=0', dtstart: DTSTART },
    HOUR_START,
    'UTC'
  )
// An id whose spread leaves at least one tick before it starts.
const LATE_SPREAD_ID = Array.from({ length: 100 }, (_, index) => `auto-${index}`).find(
  (id) => hourlySpread(id) > 90_000
)!

/** Ticks every 60 s from `firstTick` the way the scheduler does, returning the occurrences run. */
function runTicks(id: string, rrule: string, firstTick: number, ticks: number): number[] {
  const ran: number[] = []
  let nextRunAt = HOUR_START
  const spreadMs = (occurrence: number) =>
    automationScheduleSpreadMs({ id, rrule, dtstart: DTSTART }, occurrence, 'UTC')
  for (let tick = 0; tick < ticks; tick += 1) {
    const now = firstTick + tick * 60_000
    if (automationIsDue({ nextRunAt, createdAt: DTSTART }, now, spreadMs)) {
      ran.push(latestAutomationOccurrenceAtOrBefore(rrule, DTSTART, now, 'UTC')!)
      nextRunAt = nextAutomationOccurrenceAfter(rrule, DTSTART, now, 'UTC')
    }
  }
  return ran
}

describe('automationIsDue', () => {
  it.each([0, 5_000, 59_000])(
    'runs an every-minute cron every minute (tick at +%i ms)',
    (phase) => {
      for (const id of ['auto-0', 'auto-1', 'auto-a']) {
        expect(runTicks(id, '* * * * *', HOUR_START + phase, 3)).toEqual([
          HOUR_START,
          HOUR_START + 60_000,
          HOUR_START + 120_000
        ])
      }
    }
  )

  it('starts an hourly run once its spread has passed, still for that hour', () => {
    const id = LATE_SPREAD_ID
    const spread = hourlySpread(id)
    const ran = runTicks(id, 'FREQ=HOURLY;BYMINUTE=0', HOUR_START + 1_000, 5)
    expect(ran).toEqual([HOUR_START])
    const before = (now: number) =>
      automationIsDue({ nextRunAt: HOUR_START, createdAt: DTSTART }, now, () => spread)
    expect(before(HOUR_START + spread - 1)).toBe(false)
    expect(before(HOUR_START + spread)).toBe(true)
  })

  it('starts a one-time wait exactly at the time its owner named', () => {
    const wait = {
      nextRunAt: Number.MAX_SAFE_INTEGER,
      createdAt: DTSTART,
      once: { by: HOUR_START }
    }
    expect(automationIsDue(wait, HOUR_START - 1, () => MAX_SCHEDULE_SPREAD_MS)).toBe(false)
    expect(automationIsDue(wait, HOUR_START, () => MAX_SCHEDULE_SPREAD_MS)).toBe(true)
  })
})

function hourly(nextRunAt: number): Automation {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the code under test reads only these fields
  return {
    id: LATE_SPREAD_ID,
    rrule: 'FREQ=HOURLY;BYMINUTE=0',
    dtstart: DTSTART,
    timezone: 'UTC',
    enabled: true,
    nextRunAt,
    missedRunGraceMinutes: 720
  } satisfies Partial<Automation> as Automation
}

describe('restart inside a newer occurrence spread', () => {
  it('strands the superseded held run instead of launching it before the new one', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the decision reads only status and scheduledFor
    const run = {
      status: 'pending',
      scheduledFor: HOUR_START - 3_600_000
    } satisfies Partial<AutomationRun> as AutomationRun
    const now = HOUR_START + 30_000
    expect(
      restartCatchUpDecision({
        automation: hourly(HOUR_START),
        run,
        now,
        wakeGateDelayMs: 0,
        latestOccurrence: HOUR_START,
        heldSpreadMs: hourlySpread(LATE_SPREAD_ID)
      })
    ).toBe('strand')
  })
})

describe('restart with a newer overlap skip in history', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-automation-overlap-restart-'))
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it.each([false, true])('launches only the older pending run (folded: %s)', async (folded) => {
    const hour = 3_600_000
    const heldAt = HOUR_START - (folded ? 2 : 1) * hour
    vi.setSystemTime(heldAt - 60_000)
    const store = createStore()
    store.addRepo(makeRepo())
    const automation = store.createAutomation({
      name: 'Hourly review',
      prompt: 'Check',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: 'UTC',
      timezoneExplicit: true,
      rrule: 'FREQ=HOURLY;BYMINUTE=0',
      dtstart: DTSTART,
      skipIfRunning: true
    })
    const saveOccurrence = (at: number) => {
      vi.setSystemTime(at)
      return store.createAutomationRun(automation, at, 'scheduled', undefined, {
        admit: true
      })
    }
    const held = saveOccurrence(heldAt)
    store.advanceAutomationNextRun(automation.id, heldAt)
    if (folded) {
      saveOccurrence(HOUR_START - hour)
      store.advanceAutomationNextRun(automation.id, HOUR_START - hour)
    }
    const skipped = saveOccurrence(HOUR_START)
    // The process exited after persisting the skip and before moving the schedule past it.
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
    await closeTestStores()

    vi.setSystemTime(HOUR_START + MAX_SCHEDULE_SPREAD_MS)
    const restored = createStore()
    const launched: string[] = []
    const service = new AutomationService(restored, {
      terminalLauncher: {
        available: () => true,
        launch: async ({ run }) => {
          launched.push(run.id)
          return { workspaceId: 'r1::wt1', terminalSessionId: 'tab-1' }
        }
      }
    })
    service.start()
    try {
      await vi.waitFor(() => {
        const runs = restored.listAutomationRuns(automation.id)
        expect(runs.map(({ id, status }) => [id, status])).toEqual([
          [skipped.id, 'skipped_unavailable'],
          [held.id, 'dispatched']
        ])
        expect(restored.listAutomations()[0]?.nextRunAt).toBe(HOUR_START + hour)
      })
      expect(launched).toEqual([held.id])
      expect(restored.listAutomationRuns(automation.id)[0]).toMatchObject({
        scheduledFor: folded ? HOUR_START - hour : HOUR_START,
        errorCode: 'earlierRunActive',
        ...(folded ? { occurrenceCount: 2, lastOccurrenceAt: HOUR_START } : {})
      })
    } finally {
      service.stop()
    }
  })
})

describe('restart inside the held occurrence own spread', () => {
  const held = (scheduledFor: number) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the decision reads only status and scheduledFor
    ({ status: 'pending', scheduledFor }) satisfies Partial<AutomationRun> as AutomationRun
  const decide = (now: number, heldSpreadMs: number) =>
    restartCatchUpDecision({
      automation: hourly(HOUR_START),
      run: held(HOUR_START),
      now,
      wakeGateDelayMs: 0,
      latestOccurrence: HOUR_START,
      heldSpreadMs
    })

  it('launches the held run while its offset is still running', () => {
    const spread = hourlySpread(LATE_SPREAD_ID)
    expect(spread).toBeGreaterThan(60_000)
    expect(decide(HOUR_START + 30_000, spread)).toBe('launch')
    expect(decide(HOUR_START + 60_000, spread)).toBe('launch')
  })

  it('leaves the held run to the due pass once its offset has passed', () => {
    const spread = hourlySpread(LATE_SPREAD_ID)
    expect(decide(HOUR_START + spread, spread)).toBe('due')
    expect(decide(HOUR_START + 30_000, 0)).toBe('due')
  })
})

describe('WSL host wake during a run spread', () => {
  it('waits for the next occurrence once the ready host owns the due one', () => {
    const readyAt = HOUR_START + 30_000
    const due = earliestWslHostAutomationDue([hourly(HOUR_START)], readyAt)
    expect(due?.nextRunAt).toBe(HOUR_START + 3_600_000)
    expect(due!.wakeUntil).toBeGreaterThan(
      HOUR_START + 3_600_000 + 720 * 60_000 + MAX_SCHEDULE_SPREAD_MS
    )
  })
})

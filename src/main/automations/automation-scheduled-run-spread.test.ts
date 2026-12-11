import { describe, expect, it, vi } from 'vitest'
import {
  latestAutomationOccurrenceAtOrBefore,
  nextAutomationOccurrenceAfter
} from '../../shared/automations/scheduling/automation-schedule-occurrences'
import {
  automationScheduleSpreadMs,
  MAX_SCHEDULE_SPREAD_MS
} from '../../shared/automations/scheduling/automation-schedule-spread'
import { assertAutomationOnce, WAIT_EXPIRY_MS } from '../../shared/automation-once'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { earliestWslHostAutomationDue } from '../wsl/host-lifecycle/wsl-host-automation-wake'
import {
  pickRestartCatchUpRuns,
  restartCatchUpDecision
} from './dispatch/automation-restart-catch-up'
import { automationIsDue, runDueAutomations, runOnceDue } from './automation-due-runs'
import type { AutomationTriggerRunContext } from './automation-trigger-runs'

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

describe('runOnceDue expiry without a deadline', () => {
  function waitContext(automation: Automation) {
    const runs: AutomationRun[] = []
    const expire = vi.fn(async () => undefined)
    const remove = vi.fn(async () => undefined)
    let refusal: { error: string } | null = null
    const dispatched: AutomationRun[] = []
    const ctx: AutomationTriggerRunContext = {
      store: {
        listAutomations: () => [automation],
        listAutomationRuns: () => runs,
        getLatestAutomationOccurrence: () => null,
        getAutomationScheduleSpreadMs: () => 0
      },
      runs: {
        createRun: async (_automation, scheduledFor, trigger = 'scheduled') => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runOnceDue and onceClaimed read only these fields
          const run = {
            id: `run-${runs.length + 1}`,
            automationId: automation.id,
            trigger,
            scheduledFor,
            status: 'pending'
          } as AutomationRun
          runs.push(run)
          return run
        },
        repeatSkip: async (_id, error) => {
          const last = runs.at(-1)
          return last?.status.startsWith('skipped_') && last.error === error ? last : null
        },
        updateRun: async () => {
          throw new Error('unexpected updateRun')
        },
        commitRun: async () => {
          throw new Error('unexpected commitRun')
        },
        advanceNextRun: async () => automation,
        foldEvent: async () => null
      },
      wakeGateDelayMs: 0,
      inLane: (_id, operation) => operation(),
      resolveTarget: () =>
        refusal
          ? { ok: false, error: refusal.error }
          : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runOnceDue passes target straight to describeRefusal/dispatch
            ({ ok: true, cwd: '/bot' } as ReturnType<AutomationTriggerRunContext['resolveTarget']>),
      describeRefusal: async () => refusal,
      dispatch: async () => {
        throw new Error('unexpected inline dispatch')
      },
      launch: (_automation, run) => {
        if (refusal) {
          run.status = 'skipped_unavailable'
          run.error = refusal.error
          return
        }
        run.status = 'completed'
        dispatched.push(run)
      },
      once: { expire, remove }
    }
    return {
      ctx,
      runs,
      expire,
      remove,
      dispatched,
      setRefusal: (next: { error: string } | null) => {
        refusal = next
      }
    }
  }

  function noByWait(withBot: boolean): Automation {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runOnceDue reads only these fields
    return {
      id: 'wait-1',
      enabled: true,
      createdAt: DTSTART,
      once: {},
      ...(withBot ? { bot: { botId: 'b1', runsIn: 'chat', resultsTo: 'chat' } } : {})
    } as Automation
  }

  it('wakes a bot wait with no --by once at 7-day expiry while still allowing explicit --by up to 30 days', async () => {
    const DAY = 24 * 60 * 60 * 1000
    expect(WAIT_EXPIRY_MS).toBe(7 * DAY)
    expect(() =>
      assertAutomationOnce({ createdAt: DTSTART, once: { by: DTSTART + 30 * DAY } })
    ).not.toThrow()

    const automation = noByWait(true)
    const { ctx, runs, expire, dispatched } = waitContext(automation)
    const expiryAt = DTSTART + 7 * DAY

    await runOnceDue(ctx, automation.id, expiryAt - 1)
    expect(runs).toHaveLength(0)
    expect(expire).not.toHaveBeenCalled()

    await runOnceDue(ctx, automation.id, expiryAt)
    await runOnceDue(ctx, automation.id, expiryAt + 60_000)

    expect(expire).not.toHaveBeenCalled()
    expect(dispatched).toHaveLength(1)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ trigger: 'scheduled', scheduledFor: expiryAt })
  })

  it('folds repeated refusals on a dead target and retries once the target recovers', async () => {
    const automation = noByWait(true)
    const { ctx, runs, expire, dispatched, setRefusal } = waitContext(automation)
    const expiryAt = DTSTART + WAIT_EXPIRY_MS

    setRefusal({ error: 'Bot is paused.' })
    await runOnceDue(ctx, automation.id, expiryAt)
    await runOnceDue(ctx, automation.id, expiryAt + 60_000)
    await runOnceDue(ctx, automation.id, expiryAt + 120_000)

    expect(expire).not.toHaveBeenCalled()
    expect(dispatched).toHaveLength(0)
    expect(runs).toHaveLength(1)
    expect(runs[0]?.status).toBe('skipped_unavailable')

    setRefusal(null)
    await runOnceDue(ctx, automation.id, expiryAt + 180_000)
    await runOnceDue(ctx, automation.id, expiryAt + 240_000)

    expect(dispatched).toHaveLength(1)
    expect(runs).toHaveLength(2)
    expect(runs[1]).toMatchObject({
      trigger: 'scheduled',
      scheduledFor: expiryAt,
      status: 'completed'
    })
  })

  it('still expires a non-bot wait with no --by unrun, unless claimed before lane entry', async () => {
    const automation = noByWait(false)
    const { ctx, runs, expire, dispatched } = waitContext(automation)

    // A stale empty snapshot must not expire a wait claimed by an event before lane entry.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: onceClaimed reads only trigger and status
    runs.push({
      id: 'event-run-1',
      automationId: automation.id,
      trigger: 'event',
      status: 'pending'
    } as AutomationRun)
    await runOnceDue(ctx, automation.id, DTSTART + WAIT_EXPIRY_MS, [])
    expect(expire).not.toHaveBeenCalled()

    runs.length = 0
    await runOnceDue(ctx, automation.id, DTSTART + WAIT_EXPIRY_MS, [])

    expect(expire).toHaveBeenCalledTimes(1)
    expect(runs).toHaveLength(0)
    expect(dispatched).toHaveLength(0)
  })

  it('does not remove a finished wait when a manual launch starts before lane entry', async () => {
    const automation = noByWait(true)
    const { ctx, runs, remove } = waitContext(automation)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removeFinishedWait and onceRunFinished read only trigger and status
    runs.push({
      id: 'run-done',
      automationId: automation.id,
      trigger: 'scheduled',
      status: 'completed'
    } as AutomationRun)
    ctx.store.listAutomationRunsByAutomation = () => new Map([[automation.id, [...runs]]])
    let injectManualOnLane = true
    ctx.inLane = (_id, operation) => {
      if (injectManualOnLane) {
        injectManualOnLane = false
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hasInFlightLaunch reads only status
        runs.push({
          id: 'run-manual',
          automationId: automation.id,
          trigger: 'manual',
          status: 'pending'
        } as AutomationRun)
      }
      return operation()
    }

    await runDueAutomations({
      ctx,
      now: DTSTART + WAIT_EXPIRY_MS,
      isActive: () => true,
      captureTarget: (listed) => listed
    })
    expect(remove).not.toHaveBeenCalled()

    runs[1]!.status = 'completed'
    await runDueAutomations({
      ctx,
      now: DTSTART + WAIT_EXPIRY_MS + 60_000,
      isActive: () => true,
      captureTarget: (listed) => listed
    })
    expect(remove).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledWith(automation.id)
  })

  it('catches up an unclaimed pending scheduled run for an enabled once wait across restart', () => {
    const enabledWait = noByWait(true)
    const disabledWait = { ...enabledWait, id: 'wait-disabled', enabled: false }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restart catch-up reads only these fields
    const pendingRun = {
      id: 'run-pending',
      automationId: enabledWait.id,
      trigger: 'scheduled',
      status: 'pending',
      scheduledFor: DTSTART + WAIT_EXPIRY_MS
    } as AutomationRun
    const disabledRun = { ...pendingRun, id: 'run-disabled', automationId: disabledWait.id }

    const picked = pickRestartCatchUpRuns([enabledWait, disabledWait], [pendingRun, disabledRun])
    expect([...picked.keys()]).toEqual([enabledWait.id])
    expect(
      restartCatchUpDecision({
        automation: enabledWait,
        run: pendingRun,
        now: DTSTART + WAIT_EXPIRY_MS + 60_000,
        wakeGateDelayMs: 0,
        latestOccurrence: null,
        heldSpreadMs: 0
      })
    ).toBe('launch')
    expect(
      restartCatchUpDecision({
        automation: disabledWait,
        run: disabledRun,
        now: DTSTART + WAIT_EXPIRY_MS + 60_000,
        wakeGateDelayMs: 0,
        latestOccurrence: null,
        heldSpreadMs: 0
      })
    ).toBe('strand')
  })
})

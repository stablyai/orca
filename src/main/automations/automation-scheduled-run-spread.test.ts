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
import {
  earliestWslHostAutomationDue,
  WslHostAutomationWake,
  type WslHostAutomationDue
} from '../wsl/host-lifecycle/wsl-host-automation-wake'
import {
  pickRestartCatchUpRuns,
  restartCatchUpDecision
} from './dispatch/automation-restart-catch-up'
import { automationIsDue, runDueAutomations, runOnceDue } from './automation-due-runs'
import { runScheduledOccurrence, type AutomationTriggerRunContext } from './automation-trigger-runs'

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

type TriggerRuns = AutomationTriggerRunContext['runs']

/** A trigger context whose unused paths throw; tests supply what they exercise. */
function stubTriggerContext({
  runs,
  ...overrides
}: Partial<Omit<AutomationTriggerRunContext, 'runs'>> &
  Pick<AutomationTriggerRunContext, 'store' | 'resolveTarget' | 'launch'> & {
    runs: Pick<TriggerRuns, 'createRun' | 'advanceNextRun'> & Partial<TriggerRuns>
  }): AutomationTriggerRunContext {
  return {
    wakeGateDelayMs: 0,
    inLane: (_id, operation) => operation(),
    describeRefusal: async () => null,
    dispatch: async () => {
      throw new Error('unexpected inline dispatch')
    },
    once: null,
    ...overrides,
    runs: {
      repeatSkip: async () => null,
      foldEvent: async () => null,
      updateRun: async () => {
        throw new Error('unexpected updateRun')
      },
      commitRun: async () => {
        throw new Error('unexpected commitRun')
      },
      ...runs
    }
  }
}

describe('due pass after a missed tick', () => {
  it('waits for the selected occurrence spread when the saved next run points to an older slot', async () => {
    const automation = hourly(HOUR_START - 3_600_000)
    const createRun = vi.fn<TriggerRuns['createRun']>(
      async (_automation, scheduledFor) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only scheduledFor is read by this fixture.
        ({ scheduledFor }) as AutomationRun
    )
    const advanceNextRun = vi.fn<TriggerRuns['advanceNextRun']>(async () => automation)
    let advancing: Promise<unknown> | undefined
    const launch = vi.fn<AutomationTriggerRunContext['launch']>(
      (_automation, _run, _target, afterCreate) => {
        // The real launcher runs afterCreate before dispatch; no agent is needed to test admission.
        advancing = afterCreate?.()
      }
    )
    const ctx = stubTriggerContext({
      store: {
        listAutomations: () => [automation],
        listAutomationRuns: () => [],
        getLatestAutomationOccurrence: (entry, now) => {
          if (now === undefined) {
            throw new Error('the due pass passes its own now')
          }
          return latestAutomationOccurrenceAtOrBefore(entry.rrule, DTSTART, now, 'UTC')
        },
        getAutomationScheduleSpreadMs: (entry, occurrence) =>
          automationScheduleSpreadMs(entry, occurrence, 'UTC')
      },
      runs: { createRun, advanceNextRun },
      resolveTarget: () => ({
        ok: false,
        errorCode: 'noDispatchHost',
        error: 'Unavailable in test'
      }),
      launch
    })
    const tick = async (now: number) => {
      await runDueAutomations({ ctx, now, isActive: () => true, captureTarget: (entry) => entry })
      await advancing
    }
    const eligibleAt = HOUR_START + hourlySpread(LATE_SPREAD_ID)
    await tick(HOUR_START + 30_000)
    await tick(eligibleAt - 1)
    expect(createRun).not.toHaveBeenCalled()
    expect(advanceNextRun).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()

    await tick(eligibleAt)
    expect(createRun).toHaveBeenCalledExactlyOnceWith(automation, HOUR_START)
    expect(advanceNextRun).toHaveBeenCalledExactlyOnceWith(automation.id, eligibleAt)
    expect(launch).toHaveBeenCalledTimes(1)
  })
})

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
  const decide = (now: number, heldSpreadMs: number, nextRunAt = HOUR_START) =>
    restartCatchUpDecision({
      automation: hourly(nextRunAt),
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

  it('uses the held run offset even when the saved next run is older', () => {
    const spread = hourlySpread(LATE_SPREAD_ID)
    const olderSlot = HOUR_START - 3_600_000
    expect(decide(HOUR_START + spread - 1, spread, olderSlot)).toBe('launch')
    expect(decide(HOUR_START + spread, spread, olderSlot)).toBe('due')
  })

  it('leaves the held run to the due pass once its offset has passed', () => {
    const spread = hourlySpread(LATE_SPREAD_ID)
    expect(decide(HOUR_START + spread, spread)).toBe('due')
    expect(decide(HOUR_START + 30_000, 0)).toBe('due')
  })
})

describe('WSL host wake during a run spread', () => {
  it.each([
    [10, 1],
    [70, 1],
    [100, 0]
  ])(
    'wakes %i minutes after the first due run only if the latest slot is still in grace',
    async (minutesSinceFirstRun, expectedWakes) => {
      let now = HOUR_START - 5 * 60_000
      let saved: Record<string, WslHostAutomationDue> = {}
      let fire = () => {}
      const wakes: string[] = []
      const deps = {
        load: () => saved,
        save: (due: typeof saved) => {
          saved = due
        },
        listAutomations: async () => [{ ...hourly(HOUR_START), missedRunGraceMinutes: 30 }],
        now: () => now,
        setTimer: (_delay: number, task: () => void) => {
          fire = task
          return () => {}
        },
        isConnected: async () => false,
        wake: async (host: string) => {
          wakes.push(host)
        }
      }
      const learner = new WslHostAutomationWake(deps)
      await learner.learn('synthetic')
      learner.dispose()

      now = HOUR_START + minutesSinceFirstRun * 60_000
      const reboot = new WslHostAutomationWake(deps)
      reboot.start()
      fire()
      await new Promise<void>((resolve) => setImmediate(resolve))
      reboot.dispose()

      expect(wakes).toEqual(expectedWakes ? ['synthetic'] : [])
      expect(saved.synthetic.nextRunAt).toBe(
        HOUR_START + (minutesSinceFirstRun < 60 ? 1 : 2) * 3_600_000
      )
    }
  )

  it('waits for the next occurrence once the ready host owns the due one', () => {
    const readyAt = HOUR_START + 30_000
    const due = earliestWslHostAutomationDue([hourly(HOUR_START)], readyAt)
    expect(due?.nextRunAt).toBe(HOUR_START + 3_600_000)
    expect(due!.wakeUntil).toBeGreaterThan(
      HOUR_START + 3_600_000 + 720 * 60_000 + MAX_SCHEDULE_SPREAD_MS
    )
  })
})

describe('the consecutive-failure breaker on scheduled runs', () => {
  const failedRun = (id: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the breaker reads only status and errorCode
    ({ id, automationId: LATE_SPREAD_ID, status: 'dispatch_failed' }) as AutomationRun

  it('mutes scheduled runs after two consecutive dispatch failures and alerts once a day', async () => {
    const automation = hourly(HOUR_START)
    const runs: AutomationRun[] = [failedRun('f2'), failedRun('f1')]
    const created: AutomationRun[] = []
    const onRunsMuted = vi.fn()
    const launch = vi.fn<AutomationTriggerRunContext['launch']>()
    const advanceNextRun = vi.fn<TriggerRuns['advanceNextRun']>(async () => automation)
    const ctx = stubTriggerContext({
      store: {
        listAutomations: () => [automation],
        listAutomationRuns: () => runs,
        getLatestAutomationOccurrence: (entry, now) =>
          latestAutomationOccurrenceAtOrBefore(entry.rrule, DTSTART, now ?? 0, 'UTC'),
        getAutomationScheduleSpreadMs: () => 0
      },
      runs: {
        createRun: async (_automation, scheduledFor) => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the breaker reads only id/status/error fields
          const run = {
            id: `skip-${created.length + 1}`,
            automationId: automation.id,
            trigger: 'scheduled',
            scheduledFor,
            status: 'pending',
            createdAt: HOUR_START
          } as AutomationRun
          runs.unshift(run)
          created.push(run)
          return run
        },
        repeatSkip: async (_id, error) =>
          runs
            .toReversed()
            .find((run) => run.status.startsWith('skipped_') && run.error === error) ?? null,
        updateRun: async (result) => {
          const run = runs.find((entry) => entry.id === result.runId)!
          run.status = result.status
          run.error = result.error ?? null
          run.errorCode = result.errorCode ?? undefined
          return run
        },
        advanceNextRun
      },
      resolveTarget: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the breaker returns before dispatch reads it
        ({ ok: true, cwd: '/bot' }) as ReturnType<AutomationTriggerRunContext['resolveTarget']>,
      launch,
      onRunsMuted
    })

    await runScheduledOccurrence(ctx, automation, HOUR_START + 60_000)
    expect(launch).not.toHaveBeenCalled()
    expect(onRunsMuted).toHaveBeenCalledExactlyOnceWith(automation, 2)
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({
      status: 'skipped_unavailable',
      errorCode: 'consecutiveRunFailures'
    })
    expect(advanceNextRun).toHaveBeenCalledWith(automation.id, HOUR_START + 60_000)

    // The next occurrence folds into the same skip row and does not alert again the same day.
    await runScheduledOccurrence(ctx, automation, HOUR_START + 3_600_000 + 60_000)
    expect(launch).not.toHaveBeenCalled()
    expect(onRunsMuted).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(1)
  })

  it('lets a run through while fewer than two dispatch failures are consecutive', async () => {
    const automation = hourly(HOUR_START)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the breaker reads only status and errorCode
    const completed = {
      id: 'c1',
      automationId: LATE_SPREAD_ID,
      status: 'completed'
    } as AutomationRun
    const runs: AutomationRun[] = [failedRun('f1'), completed]
    const launched: AutomationRun[] = []
    const onRunsMuted = vi.fn()
    const ctx = stubTriggerContext({
      store: {
        listAutomations: () => [automation],
        listAutomationRuns: () => runs,
        getLatestAutomationOccurrence: (entry, now) =>
          latestAutomationOccurrenceAtOrBefore(entry.rrule, DTSTART, now ?? 0, 'UTC'),
        getAutomationScheduleSpreadMs: () => 0
      },
      runs: {
        createRun: async (_automation, scheduledFor) => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch only reads scheduledFor
          const run = { id: 'r1', scheduledFor, status: 'pending' } as AutomationRun
          runs.unshift(run)
          return run
        },
        advanceNextRun: async () => automation
      },
      resolveTarget: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch does not read it here
        ({ ok: true, cwd: '/bot' }) as ReturnType<AutomationTriggerRunContext['resolveTarget']>,
      launch: (_automation, run) => {
        launched.push(run)
      },
      onRunsMuted
    })

    await runScheduledOccurrence(ctx, automation, HOUR_START + 60_000)
    expect(launched).toHaveLength(1)
    expect(onRunsMuted).not.toHaveBeenCalled()
  })
})

describe('runOnceDue expiry without a deadline', () => {
  function waitContext(automation: Automation) {
    const runs: AutomationRun[] = []
    const expire = vi.fn(async () => undefined)
    let refusal: { error: string } | null = null
    const dispatched: AutomationRun[] = []
    const ctx = stubTriggerContext({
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
        advanceNextRun: async () => automation
      },
      resolveTarget: () =>
        refusal
          ? { ok: false, error: refusal.error }
          : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runOnceDue passes target straight to describeRefusal/dispatch
            ({ ok: true, cwd: '/bot' } as ReturnType<AutomationTriggerRunContext['resolveTarget']>),
      describeRefusal: async () => refusal,
      launch: (_automation, run) => {
        if (refusal) {
          run.status = 'skipped_unavailable'
          run.error = refusal.error
          return
        }
        run.status = 'completed'
        dispatched.push(run)
      },
      once: { expire, remove: async () => undefined }
    })
    return {
      ctx,
      runs,
      expire,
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

import { describe, expect, it, vi } from 'vitest'
import { automationScheduleSpreadMs } from '../../shared/automations/scheduling/automation-schedule-spread'
import {
  assertAutomationOnce,
  onceStartRetryState,
  WAIT_EXPIRY_MS
} from '../../shared/automation-once'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import {
  pickRestartCatchUpRuns,
  restartCatchUpDecision
} from './dispatch/automation-restart-catch-up'
import { runOnceDue } from './automation-due-runs'
import {
  runForEvent,
  takingAutomation,
  type AutomationTriggerRunContext
} from './automation-trigger-runs'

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
      turnOff: async () => undefined,
      ...runs
    }
  }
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
        getSshTarget: () => undefined,
        parts: {
          automations: {
            getLatestAutomationOccurrence: () => null,
            leavesWithBot: () => false,
            getAutomationScheduleSpreadMs: () => 0
          }
        }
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

    await runOnceDue(ctx, automation, expiryAt - 1)
    expect(runs).toHaveLength(0)
    expect(expire).not.toHaveBeenCalled()

    await runOnceDue(ctx, automation, expiryAt)
    await runOnceDue(ctx, automation, expiryAt + 60_000)

    expect(expire).not.toHaveBeenCalled()
    expect(dispatched).toHaveLength(1)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ trigger: 'scheduled', scheduledFor: expiryAt })
  })

  it('does not give a reply turn a wait already taken at expiry', async () => {
    const automation = noByWait(true)
    automation.on = [{ id: 'inbox', source: 'slack', event: 'message' }]
    const { ctx } = waitContext(automation)
    const event = {
      triggerId: 'inbox',
      source: 'slack',
      event: 'message',
      key: 'next-message',
      occurredAt: DTSTART + WAIT_EXPIRY_MS
    } as const

    expect(takingAutomation(ctx.store, automation.id, event)).toBe(automation)
    await runOnceDue(ctx, automation, event.occurredAt)

    expect(takingAutomation(ctx.store, automation.id, event)).toBeNull()
  })

  it('records a reply turn given a wait its deadline run also took, so a start retry never repeats it', async () => {
    const automation = noByWait(true)
    automation.on = [{ id: 'inbox', source: 'slack', event: 'message' }]
    const { ctx, runs } = waitContext(automation)
    ctx.launch = () => undefined
    ctx.runs.updateRun = async ({ runId, status }) => {
      const run = runs.find((entry) => entry.id === runId)!
      run.status = status
      return run
    }
    const event = {
      triggerId: 'inbox',
      source: 'slack',
      event: 'message',
      key: 'next-message',
      occurredAt: DTSTART + WAIT_EXPIRY_MS
    } as const

    expect(takingAutomation(ctx.store, automation.id, event)).toBe(automation)
    await runOnceDue(ctx, automation, event.occurredAt)
    expect(runs.map((run) => [run.trigger, run.status])).toEqual([['scheduled', 'pending']])

    expect(await runForEvent(ctx, automation.id, event, { inTurn: null })).toMatchObject({
      trigger: 'event',
      status: 'completed'
    })
    Object.assign(runs[0], { status: 'dispatch_failed', retryableStartFailure: true })
    expect(onceStartRetryState(automation, runs, event.occurredAt + WAIT_EXPIRY_MS)).toEqual({
      kind: 'claimed'
    })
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

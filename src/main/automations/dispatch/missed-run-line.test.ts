import { expect, it } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '#shared/automations/history/automation-run'
import type { AutomationTriggerRunContext } from '../automation-trigger-runs'
import {
  holdRestartCatchUp,
  settleRestartCatchUp,
  type RestartCatchUp
} from './automation-restart-catch-up'
import { missedRunLine } from './missed-run-line'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 2, 15)
const SLOTS: Record<string, number> = { c: NOW - 2 * HOUR, a: NOW - 4 * HOUR, b: NOW - 3 * HOUR }

it('runs every missed run once, oldest first and one at a time, across a restart', async () => {
  const automations = Object.keys(SLOTS).map(
    (id) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the code under test reads only these fields
      ({
        id,
        enabled: true,
        nextRunAt: NOW + 20 * HOUR,
        missedRunGraceMinutes: 720
      }) satisfies Partial<Automation> as Automation
  )
  const runs = automations.map(
    ({ id }) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the code under test reads only these fields
      ({
        id: `run-${id}`,
        automationId: id,
        trigger: 'scheduled',
        status: 'pending',
        scheduledFor: SLOTS[id],
        startedAt: null
      }) satisfies Partial<AutomationRun> as AutomationRun
  )
  const store = {
    listAutomations: () => automations,
    listAutomationRuns: (id?: string) => runs.filter((run) => !id || run.automationId === id),
    parts: {
      automations: {
        getLatestAutomationOccurrence: ({ id }: Pick<Automation, 'id'>) => SLOTS[id]!,
        getAutomationScheduleSpreadMs: () => 0
      }
    }
  }
  const started: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a held run reaches only these members
  const ctx = {
    store,
    wakeGateDelayMs: 0,
    resolveTarget: () => ({ ok: false, error: 'unused' }),
    launch: (_automation, run) => void started.push(run.id)
  } satisfies Partial<AutomationTriggerRunContext> as unknown as AutomationTriggerRunContext
  const pass = async (catchUp: RestartCatchUp | null, now: number) => {
    const line = missedRunLine(ctx, now, 1)
    const shared = { now, captureTarget: (listed: Automation) => listed, alert: () => {} }
    await settleRestartCatchUp(catchUp, { ctx: line.ctx, ...shared })
    return line.launchOldest()
  }

  let waiting = await pass(holdRestartCatchUp(store, true).catchUp, NOW)
  // Launched, but its row does not say so yet.
  waiting = await pass(waiting, NOW + 1_000)
  expect(started).toEqual(['run-a'])
  const first = runs.find((run) => run.id === 'run-a')!
  Object.assign(first, { status: 'dispatched', startedAt: NOW })

  // Orca restarts while the first agent works on: the saved rows are all that is left of the line.
  waiting = await pass(holdRestartCatchUp(store, true).catchUp, NOW + 60_000)
  expect(started).toEqual(['run-a'])

  first.status = 'completed'
  expect(isFinalAutomationRunStatus(first.status)).toBe(true)
  waiting = await pass(waiting, NOW + 120_000)
  expect(started).toEqual(['run-a', 'run-b'])
  Object.assign(
    runs.find((run) => run.id === 'run-b')!,
    { status: 'skipped_precheck' }
  )
  expect(await pass(waiting, NOW + 180_000)).toBeNull()
  expect(started).toEqual(['run-a', 'run-b', 'run-c'])
})

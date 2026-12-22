import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Store } from '../../persistence/loading-store/store'
import type { NextDueRun } from '../automation-due-runs'
import type { AutomationTriggerRunContext } from '../automation-trigger-runs'
import { describeStrandedAutomationRun } from '../observation/run-completion-watcher'
import { missedBeyondGrace } from './dispatch-refusal'

/**
 * Per automation, its newest scheduled run when Orca stopped before claiming it. Its occurrence
 * already moved the schedule on, so only this row can still give it its one Grace run. A later
 * manual or event run (Run now while it was stuck) does not hide it.
 */
export function pickRestartCatchUpRuns(
  automations: readonly Automation[],
  runs: readonly AutomationRun[]
): Map<string, AutomationRun> {
  const newest = new Map<string, AutomationRun>()
  for (const run of runs) {
    // Slots skipped because this row was already queued do not supersede it.
    if (run.trigger !== 'scheduled' || run.errorCode === 'earlierRunQueued') {
      continue
    }
    const current = newest.get(run.automationId)
    if (!current || run.scheduledFor > current.scheduledFor) {
      newest.set(run.automationId, run)
    }
  }
  const picked = new Map<string, AutomationRun>()
  for (const automation of automations) {
    const run = newest.get(automation.id)
    // A dispatching row may already have reached its agent, so only an unclaimed row reruns.
    if (run && run.status === 'pending' && automation.enabled) {
      picked.set(automation.id, run)
    }
  }
  return picked
}

/**
 * Launch the held row when it is still within Grace and no occurrence is due; leave it to the due
 * pass when that pass will pick this same occurrence now; strand it otherwise.
 */
export function restartCatchUpDecision(input: {
  automation: Automation | undefined
  run: AutomationRun | undefined
  now: number
  wakeGateDelayMs: number
  /** The occurrence a due pass at `now` would run. */
  latestOccurrence: number | null
  /** The held run's spread after its occurrence, which is not lateness. */
  heldSpreadMs: number
  /** How long it waited behind other late runs, which is not lateness either. */
  inLineMs?: number
}): 'launch' | 'due' | 'strand' | 'settled' {
  const { automation, run } = input
  if (!run || run.status !== 'pending') {
    return 'settled'
  }
  if (!automation || !automation.enabled) {
    return 'strand'
  }
  if (automation.once) {
    return 'launch'
  }
  if (
    missedBeyondGrace({
      automation,
      scheduledFor: run.scheduledFor,
      now: input.now,
      wakeGateDelayMs: input.wakeGateDelayMs,
      spreadMs: input.heldSpreadMs,
      inLineMs: input.inLineMs
    })
  ) {
    return 'strand'
  }
  // A newer occurrence came, even one still in its spread: it replaces this row, so the held row
  // never runs right before it. The same occurrence is the due pass's once its spread has passed.
  if (automation.nextRunAt <= input.now) {
    if (input.latestOccurrence !== run.scheduledFor) {
      return 'strand'
    }
    return run.scheduledFor + input.heldSpreadMs <= input.now ? 'due' : 'launch'
  }
  return 'launch'
}

/** What a restart left to settle: at the first admitted pass, or a late row at its turn. */
type RestartCatchUp = {
  held: Map<string, AutomationRun>
  /** Automations whose unclaimed rows the restart stranded. */
  stranded: Set<string>
  /** Automations whose owner heard of it: one notice each, however many rows failed. */
  alerted: Set<string>
}

type CatchUpPass = {
  ctx: AutomationTriggerRunContext
  now: number
  captureTarget: (listed: Automation) => Automation
  alert: (automation: Automation) => void
}

/** Splits retained runs into the rows startup strands and the rows held for catch-up. */
export function holdRestartCatchUp(
  store: Pick<Store, 'listAutomations' | 'listAutomationRuns'>,
  /** False when nothing strands the reconciled rows, so no owner hears they failed. */
  strands: boolean
): {
  reconciled: readonly AutomationRun[]
  catchUp: RestartCatchUp | null
} {
  const runs = store.listAutomationRuns()
  if (!runs.some((run) => run.status === 'pending')) {
    return { reconciled: runs, catchUp: null }
  }
  const held = pickRestartCatchUpRuns(store.listAutomations(), runs)
  const reconciled: AutomationRun[] = []
  const stranded = new Set<string>()
  for (const run of runs) {
    if (held.get(run.automationId)?.id === run.id) {
      continue
    }
    reconciled.push(run)
    if (strands && run.status === 'pending') {
      stranded.add(run.automationId)
    }
  }
  return {
    reconciled,
    catchUp: held.size > 0 || stranded.size > 0 ? { held, stranded, alerted: new Set() } : null
  }
}

/** Settles held rows among a pass's due runs: before each, its own row and the ones no newer than its
 *  late slot, then the rest. So late runs start oldest first, and a due run finds its own row settled. */
export function heldRowSettler(
  catchUp: RestartCatchUp | null,
  pass: CatchUpPass
): (next?: NextDueRun) => Promise<void> {
  return async (next) => {
    if (!catchUp) {
      return
    }
    const rows = [...catchUp.held]
      .filter(
        ([automationId, { scheduledFor }]) =>
          !next ||
          next.automationId === automationId ||
          (next.lateSlot !== undefined && scheduledFor <= next.lateSlot)
      )
      .sort(([, a], [, b]) => a.scheduledFor - b.scheduledFor)
    await settleHeldRows(catchUp, rows, pass)
  }
}

/** Grace gives a run Orca stopped before launching one more try, like an occurrence missed while off. */
async function settleHeldRows(
  { held, stranded, alerted }: RestartCatchUp,
  rows: readonly [string, AutomationRun][],
  pass: CatchUpPass
): Promise<void> {
  const { ctx, now } = pass
  const find = (id: string) => ctx.store.listAutomations().find((entry) => entry.id === id)
  const failed = new Set(stranded)
  stranded.clear()
  for (const [automationId, heldRun] of rows) {
    held.delete(automationId)
    const listed = find(automationId)
    const run = ctx.store.listAutomationRuns(automationId).find((entry) => entry.id === heldRun.id)
    const lateRun = { automationId, scheduledFor: heldRun.scheduledFor, now }
    const inLineMs = ctx.lateRuns.waitedMs(lateRun)
    try {
      const decision = heldRunDecision(listed, run, { ctx, now, inLineMs })
      if (decision === 'launch' && listed && run) {
        // A wait starts at once: its owner named a deadline, not a schedule with gaps to keep.
        if (!listed.once && !ctx.lateRuns.admits(lateRun)) {
          held.set(automationId, heldRun)
          continue
        }
        const automation = pass.captureTarget(listed)
        const target = ctx.resolveTarget(automation)
        const launched = ctx.launch(automation, run, target)
        if (!listed.once && !(await ctx.describeRefusal(target))) {
          ctx.lateRuns.started({ scheduledFor: run.scheduledFor, now, launched })
        }
      } else if (decision === 'strand' && run) {
        await ctx.runs.updateRun({
          runId: run.id,
          status: 'dispatch_failed',
          error: describeStrandedAutomationRun(run)
        })
        // Paused by its owner in line, or replaced by its next slot: nothing failed to start.
        if (inLineMs === 0 || (listed?.enabled && listed.nextRunAt > now)) {
          failed.add(automationId)
        }
      }
    } catch (error) {
      console.error('[automations] could not settle a run held across restart', error)
    }
  }
  for (const automationId of failed) {
    const automation = find(automationId)
    if (automation && !alerted.has(automationId)) {
      alerted.add(automationId)
      pass.alert(automation)
    }
  }
}

/** A schedule this build cannot evaluate strands its own row and never stops the others' recovery. */
function heldRunDecision(
  automation: Automation | undefined,
  run: AutomationRun | undefined,
  pass: { ctx: AutomationTriggerRunContext; now: number; inLineMs: number }
): ReturnType<typeof restartCatchUpDecision> {
  try {
    return restartCatchUpDecision({
      automation,
      run,
      now: pass.now,
      wakeGateDelayMs: pass.ctx.wakeGateDelayMs,
      latestOccurrence: automation
        ? pass.ctx.store.getLatestAutomationOccurrence(automation, pass.now)
        : null,
      heldSpreadMs:
        automation && run
          ? pass.ctx.store.getAutomationScheduleSpreadMs(automation, run.scheduledFor)
          : 0,
      inLineMs: pass.inLineMs
    })
  } catch (error) {
    console.error('[automations] could not evaluate a schedule held across restart', error)
    return run?.status === 'pending' ? 'strand' : 'settled'
  }
}

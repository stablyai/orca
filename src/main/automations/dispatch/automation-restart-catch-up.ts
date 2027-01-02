import { waitRuns } from '#shared/automation-once'
import { automationRunFailure } from '#shared/automations/history/automation-run-failure-copy'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Store } from '../../persistence/loading-store/store'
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
 * pass when that pass will pick this same occurrence now; skip it when an edit took its slot off the
 * schedule; strand it otherwise.
 */
export function restartCatchUpDecision(input: {
  automation: Automation | undefined
  run: AutomationRun | undefined
  now: number
  wakeGateDelayMs: number
  /** Latest occurrence at the due pass, or at the held slot when the schedule already advanced. */
  latestOccurrence: number | null
  /** The held run's spread after its occurrence, which is not lateness. */
  heldSpreadMs: number
}): 'launch' | 'due' | 'changed' | 'strand' | 'settled' {
  const { automation, run } = input
  if (!run || run.status !== 'pending') {
    return 'settled'
  }
  if (!automation || !automation.enabled) {
    return 'strand'
  }
  if (automation.once) {
    return waitRuns(automation, [run]).length > 0 ? 'launch' : 'strand'
  }
  if (
    missedBeyondGrace({
      automation,
      scheduledFor: run.scheduledFor,
      now: input.now,
      wakeGateDelayMs: input.wakeGateDelayMs,
      spreadMs: input.heldSpreadMs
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
  return input.latestOccurrence === run.scheduledFor ? 'launch' : 'changed'
}

/** What a restart, or the missed-run limit in the pass before, left for the next admitted scheduler pass to settle. */
export type RestartCatchUp = {
  held: Map<string, AutomationRun>
  /** Automations whose unclaimed rows the restart stranded. */
  stranded: Set<string>
  /** The held rows only waited their turn; Orca did not stop. */
  waited?: boolean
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
    catchUp: held.size > 0 || stranded.size > 0 ? { held, stranded } : null
  }
}

/** Grace gives a run Orca stopped before launching one more try, like an occurrence missed while off. */
export async function settleRestartCatchUp(
  catchUp: RestartCatchUp | null,
  pass: {
    ctx: AutomationTriggerRunContext
    now: number
    captureTarget: (listed: Automation) => Automation
    alert: (automation: Automation) => void
  }
): Promise<void> {
  const { ctx } = pass
  const find = (id: string) => ctx.store.listAutomations().find((entry) => entry.id === id)
  // One notice per automation, however many of its rows the restart failed.
  const alerted = new Set(catchUp?.stranded)
  for (const [automationId, heldRun] of catchUp?.held ?? []) {
    const listed = find(automationId)
    const run = ctx.store.listAutomationRuns(automationId).find((entry) => entry.id === heldRun.id)
    try {
      const decision = heldRunDecision(listed, run, pass)
      if (decision === 'launch' && listed && run) {
        const automation = pass.captureTarget(listed)
        ctx.launch(automation, run, ctx.resolveTarget(automation))
      } else if (decision === 'changed' && run) {
        // The owner's own edit removed this slot, so no "couldn't start" alert.
        await ctx.runs.updateRun({
          runId: run.id,
          status: 'skipped_unavailable',
          ...automationRunFailure('automationChanged')
        })
      } else if (decision === 'strand' && run && catchUp?.waited) {
        await ctx.runs.updateRun({ runId: run.id, ...waitedRunOutcome(listed, pass.now) })
      } else if (decision === 'strand' && run) {
        await ctx.runs.updateRun({
          runId: run.id,
          status: 'dispatch_failed',
          error: describeStrandedAutomationRun(run)
        })
        alerted.add(automationId)
      }
    } catch (error) {
      console.error('[automations] could not settle a run held across restart', error)
    }
  }
  for (const automationId of alerted) {
    const automation = find(automationId)
    if (automation) {
      pass.alert(automation)
    }
  }
}

/** Why a run that only waited its turn never starts. */
function waitedRunOutcome(automation: Automation | undefined, now: number) {
  return automation?.enabled
    ? {
        status: 'skipped_missed' as const,
        ...automationRunFailure(
          automation.nextRunAt <= now ? 'nextRunCameWhileWaiting' : 'missedGraceWindow'
        )
      }
    : { status: 'skipped_unavailable' as const, ...automationRunFailure('automationChanged') }
}

/** A schedule this build cannot evaluate strands its own row and never stops the others' recovery. */
function heldRunDecision(
  automation: Automation | undefined,
  run: AutomationRun | undefined,
  pass: { ctx: AutomationTriggerRunContext; now: number }
): ReturnType<typeof restartCatchUpDecision> {
  try {
    return restartCatchUpDecision({
      automation,
      run,
      now: pass.now,
      wakeGateDelayMs: pass.ctx.wakeGateDelayMs,
      latestOccurrence: automation
        ? pass.ctx.store.parts.automations.getLatestAutomationOccurrence(
            automation,
            // Check the held slot against edits without letting later queued skips supersede it.
            run && automation.nextRunAt > pass.now ? run.scheduledFor : pass.now
          )
        : null,
      heldSpreadMs:
        automation && run
          ? pass.ctx.store.parts.automations.getAutomationScheduleSpreadMs(
              automation,
              run.scheduledFor
            )
          : 0
    })
  } catch (error) {
    console.error('[automations] could not evaluate a schedule held across restart', error)
    return run?.status === 'pending' ? 'strand' : 'settled'
  }
}

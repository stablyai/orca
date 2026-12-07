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
    if (
      run.trigger !== 'scheduled' ||
      run.errorCode === 'earlierRunQueued' ||
      run.errorCode === 'earlierRunActive'
    ) {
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
    if (run && run.status === 'pending' && automation.enabled && !automation.once) {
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
  latestOccurrenceSkippedForOverlap?: boolean
  /** The held run's spread after its occurrence, which is not lateness. */
  heldSpreadMs: number
}): 'launch' | 'due' | 'strand' | 'settled' {
  const { automation, run } = input
  if (!run || run.status !== 'pending') {
    return 'settled'
  }
  if (!automation || !automation.enabled || automation.once) {
    return 'strand'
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
      return input.latestOccurrenceSkippedForOverlap ? 'launch' : 'strand'
    }
    return automation.nextRunAt + input.heldSpreadMs <= input.now ? 'due' : 'launch'
  }
  return 'launch'
}

/** What a restart left for the first admitted scheduler pass to settle. */
export type RestartCatchUp = {
  held: Map<string, AutomationRun>
  /** Automations whose unclaimed rows the restart stranded. */
  stranded: Set<string>
}

/** Splits retained runs into the rows startup strands and the rows held for catch-up. */
export function holdRestartCatchUp(
  store: Pick<Store, 'listAutomations' | 'listAutomationRuns'>,
  /** False when nothing strands the reconciled rows, so no owner hears they failed. */
  strands: boolean
): {
  reconciled: AutomationRun[]
  catchUp: RestartCatchUp | null
} {
  const runs = store.listAutomationRuns()
  const held = pickRestartCatchUpRuns(store.listAutomations(), runs)
  const reconciled = runs.filter((run) => held.get(run.automationId)?.id !== run.id)
  const stranded = new Set(
    reconciled.filter((run) => strands && run.status === 'pending').map((run) => run.automationId)
  )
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
    const runs = ctx.store.listAutomationRuns(automationId)
    const run = runs.find((entry) => entry.id === heldRun.id)
    try {
      const decision = heldRunDecision(listed, run, runs, pass)
      if (decision === 'launch' && listed && run) {
        const automation = pass.captureTarget(listed)
        ctx.launch(automation, run, ctx.resolveTarget(automation))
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

/** A schedule this build cannot evaluate strands its own row and never stops the others' recovery. */
function heldRunDecision(
  automation: Automation | undefined,
  run: AutomationRun | undefined,
  runs: readonly AutomationRun[],
  pass: { ctx: AutomationTriggerRunContext; now: number }
): ReturnType<typeof restartCatchUpDecision> {
  try {
    const latestOccurrence = automation
      ? pass.ctx.store.getLatestAutomationOccurrence(automation, pass.now)
      : null
    return restartCatchUpDecision({
      automation,
      run,
      now: pass.now,
      wakeGateDelayMs: pass.ctx.wakeGateDelayMs,
      latestOccurrence,
      latestOccurrenceSkippedForOverlap: runs.some(
        (entry) =>
          entry.trigger === 'scheduled' &&
          entry.errorCode === 'earlierRunActive' &&
          (entry.scheduledFor === latestOccurrence || entry.lastOccurrenceAt === latestOccurrence)
      ),
      heldSpreadMs:
        automation && run
          ? pass.ctx.store.getAutomationScheduleSpreadMs(automation, run.scheduledFor)
          : 0
    })
  } catch (error) {
    console.error('[automations] could not evaluate a schedule held across restart', error)
    return run?.status === 'pending' ? 'strand' : 'settled'
  }
}

import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Store } from '../../persistence/loading-store/store'
import type { AutomationTriggerRunContext } from '../automation-trigger-runs'
import { describeStrandedAutomationRun } from '../observation/run-completion-watcher'
import { missedBeyondGrace } from './dispatch-refusal'

/**
 * Per automation, its newest run when that run is a scheduled one Orca stopped before claiming. Its
 * occurrence already moved the schedule on, so only this row can still give it its one Grace run.
 */
export function pickRestartCatchUpRuns(
  automations: readonly Automation[],
  runs: readonly AutomationRun[]
): Map<string, AutomationRun> {
  const newest = new Map<string, AutomationRun>()
  for (const run of runs) {
    const current = newest.get(run.automationId)
    if (!current || run.scheduledFor > current.scheduledFor) {
      newest.set(run.automationId, run)
    }
  }
  const picked = new Map<string, AutomationRun>()
  for (const automation of automations) {
    const run = newest.get(automation.id)
    // A dispatching row may already have reached its agent, so only an unclaimed row reruns.
    if (
      run &&
      run.status === 'pending' &&
      run.trigger === 'scheduled' &&
      automation.enabled &&
      !automation.once
    ) {
      picked.set(automation.id, run)
    }
  }
  return picked
}

/**
 * Launch the held row when it is still within Grace and no occurrence is due; leave it to the due
 * pass when that pass will pick this same occurrence; strand it otherwise.
 */
export function restartCatchUpDecision(input: {
  automation: Automation | undefined
  run: AutomationRun | undefined
  now: number
  wakeGateDelayMs: number
  /** The occurrence a due pass at `now` would run. */
  latestOccurrence: number | null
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
      wakeGateDelayMs: input.wakeGateDelayMs
    })
  ) {
    return 'strand'
  }
  // A due occurrence starts this pass: the same one reuses this row, a newer one replaces it.
  if (automation.nextRunAt <= input.now) {
    return input.latestOccurrence === run.scheduledFor ? 'due' : 'strand'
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
    /** Without a run id: the restart stranded the automation's unclaimed rows. */
    alert: (automation: Automation, runId?: string) => void
  }
): Promise<void> {
  const { ctx } = pass
  const find = (id: string) => ctx.store.listAutomations().find((entry) => entry.id === id)
  for (const automationId of catchUp?.stranded ?? []) {
    const automation = find(automationId)
    if (automation) {
      pass.alert(automation)
    }
  }
  for (const [automationId, heldRun] of catchUp?.held ?? []) {
    const listed = find(automationId)
    const run = ctx.store.listAutomationRuns(automationId).find((entry) => entry.id === heldRun.id)
    const decision = restartCatchUpDecision({
      automation: listed,
      run,
      now: pass.now,
      wakeGateDelayMs: ctx.wakeGateDelayMs,
      latestOccurrence: listed ? ctx.store.getLatestAutomationOccurrence(listed, pass.now) : null
    })
    try {
      if (decision === 'launch' && listed && run) {
        const automation = pass.captureTarget(listed)
        ctx.launch(automation, run, ctx.resolveTarget(automation))
      } else if (decision === 'strand' && run) {
        await ctx.runs.updateRun({
          runId: run.id,
          status: 'dispatch_failed',
          error: describeStrandedAutomationRun(run)
        })
        if (listed) {
          pass.alert(listed, run.id)
        }
      }
    } catch (error) {
      console.error('[automations] could not settle a run held across restart', error)
    }
  }
}

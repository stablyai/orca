// One scheduler tick: each automation whose time came, a wait at its deadline or expiry included.
import type { Automation } from '../../shared/automations/automation-definition'
import type { ReadonlyAutomationRun } from '../../shared/automations/history/automation-run'
import {
  onceClaimed,
  onceDueAt,
  onceHasRetryableStartFailure,
  onceRunFinished,
  onceStartRetryState
} from '../../shared/automation-once'
import { AutomationDispatchCancelledError } from './dispatch/automation-dispatch-cancelled-error'
import { isLateStart } from './dispatch/automation-late-run-spacing'
import { recordUnevaluableAutomation } from './dispatch/dispatch-refusal'
import { runScheduledOccurrence, type AutomationTriggerRunContext } from './automation-trigger-runs'

/** Runs what is due, in list order, then late runs by slot; a malformed one never stops the rest. */
export async function runDueAutomations(input: {
  ctx: AutomationTriggerRunContext
  now: number
  /** False once the service stops or restarts; nothing more starts. */
  isActive: () => boolean
  captureTarget: (listed: Automation) => Automation
}): Promise<void> {
  const { ctx, now } = input
  const automations = lateRunsLast(ctx, now)
  const waitIds = automations
    .filter((automation) => automation.once)
    .map((automation) => automation.id)
  const waitRuns =
    waitIds.length > 0 && ctx.store.listAutomationRunsByAutomation
      ? ctx.store.listAutomationRunsByAutomation(waitIds)
      : null
  for (const automation of automations) {
    if (!input.isActive()) {
      break
    }
    const onceRuns = automation.once
      ? waitRuns
        ? (waitRuns.get(automation.id) ?? [])
        : ctx.store.listAutomationRuns(automation.id)
      : undefined
    if (automation.once && (await removeFinishedWait(ctx, automation.id, onceRuns))) {
      continue
    }
    const retryDue = onceRuns !== undefined && onceStartRetryState(onceRuns, now).kind === 'retry'
    if (
      !automation.enabled ||
      (!retryDue &&
        !automationIsDue(automation, now, (occurrence) =>
          ctx.store.getAutomationScheduleSpreadMs(automation, occurrence)
        ))
    ) {
      continue
    }
    try {
      await (automation.once
        ? runOnceDue(ctx, automation.id, now, onceRuns)
        : runScheduledOccurrence(ctx, input.captureTarget(automation), now))
    } catch (error) {
      if (
        !(error instanceof AutomationDispatchCancelledError) &&
        input.isActive() &&
        ctx.store.listAutomations().some((current) => current.id === automation.id)
      ) {
        await recordUnevaluableAutomation({ runs: ctx.runs, automation, error })
      }
    }
  }
}

/** Late runs go last, oldest slot first, so each one's turn counts from the one before it. */
function lateRunsLast(ctx: AutomationTriggerRunContext, now: number): Automation[] {
  const automations = ctx.store.listAutomations()
  const lateSlots = new Map<string, number>()
  for (const automation of automations) {
    if (automation.enabled && !automation.once && isLateStart(automation.nextRunAt, now)) {
      try {
        const slot = ctx.store.getLatestAutomationOccurrence(automation, now)
        if (slot !== null && isLateStart(slot, now)) {
          lateSlots.set(automation.id, slot)
        }
      } catch {
        // The pass itself records a schedule it cannot read.
      }
    }
  }
  return automations.toSorted((a, b) => (lateSlots.get(a.id) ?? 0) - (lateSlots.get(b.id) ?? 0))
}

/** A wait's deadline is the exact time its owner named; only a schedule is spread. */
export function automationIsDue(
  automation: Pick<Automation, 'once' | 'createdAt' | 'nextRunAt'>,
  now: number,
  spreadMs: (occurrence: number) => number
): boolean {
  const onceDue = onceDueAt(automation)
  if (onceDue !== null) {
    return onceDue <= now
  }
  return automation.nextRunAt <= now && automation.nextRunAt + spreadMs(automation.nextRunAt) <= now
}

/** A pending or dispatching run (including a manual Run now) currently holds the automation's lane. */
function hasInFlightLaunch(runs: readonly Pick<ReadonlyAutomationRun, 'status'>[]): boolean {
  return runs.some((run) => run.status === 'pending' || run.status === 'dispatching')
}

/** A wait goes once its one run has finished, however it ended; true when it went. */
async function removeFinishedWait(
  ctx: AutomationTriggerRunContext,
  automationId: string,
  prefetchedRuns?: readonly ReadonlyAutomationRun[]
): Promise<boolean> {
  const runs = prefetchedRuns ?? ctx.store.listAutomationRuns(automationId)
  if (!ctx.once || hasInFlightLaunch(runs) || !onceRunFinished(runs)) {
    return false
  }
  try {
    return await ctx.inLane(automationId, async () => {
      if (!ctx.store.listAutomations().some((entry) => entry.id === automationId)) {
        return true
      }
      if (!onceRunFinished(ctx.store.listAutomationRuns(automationId))) {
        return false
      }
      await ctx.once?.remove(automationId)
      return true
    })
  } catch (error) {
    console.warn('[automations] could not remove a finished wait:', error)
    return false
  }
}

function sameOnceRefusalSkip(
  runs: readonly ReadonlyAutomationRun[],
  error: string,
  trigger: 'scheduled' | 'event',
  dueAt: number,
  eventKey?: string
): boolean {
  const latest = runs.reduce<ReadonlyAutomationRun | null>(
    (newest, run) => (!newest || (run.createdAt ?? 0) > (newest.createdAt ?? 0) ? run : newest),
    null
  )
  return (
    latest?.status === 'skipped_unavailable' &&
    latest.trigger === trigger &&
    latest.error === error &&
    (trigger === 'event'
      ? eventKey !== undefined &&
        (latest.event?.key === eventKey || latest.eventKeys?.includes(eventKey) === true)
      : (latest.lastOccurrenceAt ?? latest.scheduledFor) === dueAt)
  )
}

/**
 * A wait at its deadline, or a bot wait at its 7-day expiry, runs once; a non-bot wait with no
 * deadline expires unrun. Claimed in the automation's lane, so an event admitted there first wins
 * and this starts nothing.
 */
export async function runOnceDue(
  ctx: AutomationTriggerRunContext,
  automationId: string,
  now: number,
  prefetchedRuns?: readonly ReadonlyAutomationRun[]
): Promise<void> {
  if (prefetchedRuns) {
    if (hasInFlightLaunch(prefetchedRuns)) {
      return
    }
    const precheckRetry = onceStartRetryState(prefetchedRuns, now)
    if (
      precheckRetry.kind === 'claimed' ||
      precheckRetry.kind === 'waiting' ||
      precheckRetry.kind === 'exhausted'
    ) {
      return
    }
  }
  const admitted = await ctx.inLane(automationId, async () => {
    const automation = ctx.store.listAutomations().find((entry) => entry.id === automationId)
    const dueAt = automation ? onceDueAt(automation) : null
    if (!automation?.enabled || dueAt === null) {
      return null
    }
    const runs = prefetchedRuns ?? ctx.store.listAutomationRuns(automationId)
    const retry = onceStartRetryState(runs, now)
    if (retry.kind === 'claimed' || retry.kind === 'waiting' || retry.kind === 'exhausted') {
      return null
    }
    if (retry.kind === 'none' && dueAt > now) {
      return null
    }
    if (retry.kind === 'none' && automation.once?.by === undefined && !automation.bot) {
      if (prefetchedRuns) {
        const fresh = ctx.store.listAutomationRuns(automationId)
        if (onceClaimed(fresh) || onceHasRetryableStartFailure(fresh)) {
          return null
        }
      }
      await ctx.once?.expire(automation)
      return null
    }
    const target = ctx.resolveTarget(automation)
    const refusal = await ctx.describeRefusal(target)
    const scheduledFor = retry.kind === 'retry' ? retry.scheduledFor : dueAt
    const trigger = retry.kind === 'retry' ? retry.trigger : 'scheduled'
    const event = retry.kind === 'retry' ? retry.event : undefined
    // A refused once run claims nothing, so the next tick tries again; an unchanged refusal
    // short-circuits here without rescanning history or re-publishing.
    if (refusal) {
      if (
        sameOnceRefusalSkip(runs, refusal.error, trigger, scheduledFor, event?.key) ||
        (await ctx.runs.repeatSkip(automationId, refusal.error, scheduledFor, event))
      ) {
        return null
      }
    }
    if (prefetchedRuns) {
      const latestRetry = onceStartRetryState(ctx.store.listAutomationRuns(automationId), now)
      if (
        latestRetry.kind === 'claimed' ||
        latestRetry.kind === 'waiting' ||
        latestRetry.kind === 'exhausted'
      ) {
        return null
      }
    }
    const run =
      retry.kind === 'retry'
        ? await ctx.runs.createRun(automation, retry.scheduledFor, retry.trigger, retry.event)
        : await ctx.runs.createRun(automation, dueAt, 'scheduled')
    return { automation, run, target }
  })
  if (admitted) {
    // Detached like scheduled runs so a slow once-wait launch or retry never stalls the scheduler pass.
    void ctx.launch(admitted.automation, admitted.run, admitted.target)
  }
}

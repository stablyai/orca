import type { StorePartsPick } from '../persistence/loading-store/store-parts'
import type { Automation } from '../../shared/automations/automation-definition'
import { DeliverAgainError } from '#shared/connectors/deliver-again-error'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../shared/automations/history/automation-run'
import { runHasEvent, type AutomationRunEvent } from '../../shared/automation-event-triggers'
import type { Store } from '../persistence/loading-store/store'
import type { AutomationRunWriter } from './run-history/run-writer'
import type { AutomationRunTargetResult } from './ownership/run-target-resolution'
import { earlierRunWaitsInChat, runWaitsAtLimit } from './dispatch/earlier-run-waits'
import { missedBeyondGrace, recordMissedRun } from './dispatch/dispatch-refusal'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '../../shared/automations/history/automation-run-failure-copy'
import { onceClaimed, onceHasRetryableStartFailure, waitMadeAt } from '../../shared/automation-once'
import { isAutomationMovingToWsl } from '../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { scheduledStartRetryDue } from '../../shared/automations/scheduling/automation-start-retry'

/** What a wait does beyond a run, whose run row is how its chat shows it ended: its expiry with no
 *  run, and its deletion after the run. */
export type AutomationOnceEffects = {
  /** No deadline, and nothing came: Orca says so and deletes it, starting no agent. */
  expire(automation: Automation): Promise<void>
  /** Its one run has finished. */
  remove(automationId: string): Promise<unknown>
}

export type AutomationTriggerRunContext = {
  store: Pick<Store, 'listAutomations' | 'listAutomationRuns'> &
    StorePartsPick<{
      automations:
        | 'getLatestAutomationOccurrence'
        | 'getAutomationScheduleSpreadMs'
        | 'leavesWithBot'
    }> &
    Partial<Pick<Store, 'listAutomationRunsByAutomation'>>
  runs: AutomationRunWriter
  /** The wait the wake gate imposed before this scheduler pass. */
  wakeGateDelayMs: number
  /** The automation's dispatch lane; the operation must not dispatch itself. */
  inLane<T>(automationId: string, operation: () => Promise<T>): Promise<T>
  describeRefusal(
    target: AutomationRunTargetResult,
    automation: Automation,
    trigger: AutomationRun['trigger']
  ): Promise<AutomationRunFailure | null>
  resolveTarget(automation: Automation): AutomationRunTargetResult
  dispatch(
    automation: Automation,
    run: AutomationRun,
    target: AutomationRunTargetResult
  ): Promise<AutomationRun>
  /** Detached so due runs start together; `afterCreate` runs first, ahead of a blocked lane. */
  launch(
    automation: Automation,
    run: AutomationRun,
    target: AutomationRunTargetResult,
    afterCreate?: () => Promise<unknown>
  ): void
  once: AutomationOnceEffects | null
}

export const isAutomationHeld = (
  { store }: Pick<AutomationTriggerRunContext, 'store'>,
  automation: Automation
): boolean =>
  isAutomationMovingToWsl(automation) || store.parts.automations.leavesWithBot(automation)

export async function runScheduledOccurrence(
  ctx: AutomationTriggerRunContext,
  automation: Automation,
  now: number
): Promise<void> {
  const scheduledFor = ctx.store.parts.automations.getLatestAutomationOccurrence(automation, now)
  if (scheduledFor === null) {
    await ctx.runs.advanceNextRun(automation.id, now)
    return
  }
  // After a missed tick, the latest occurrence can be newer than the one the due pass checked.
  const spreadMs = ctx.store.parts.automations.getAutomationScheduleSpreadMs(
    automation,
    scheduledFor
  )
  if (now < scheduledFor + spreadMs) {
    return
  }
  if (
    missedBeyondGrace({
      automation,
      scheduledFor,
      now,
      wakeGateDelayMs: ctx.wakeGateDelayMs,
      spreadMs
    })
  ) {
    await recordMissedRun({ runs: ctx.runs, automation, scheduledFor })
    await ctx.runs.advanceNextRun(automation.id, now)
    return
  }

  // Fold recurring refusals before creating rows so they do not evict real run history.
  const target = ctx.resolveTarget(automation)
  const refusal = await ctx.describeRefusal(target, automation, 'scheduled')
  // The move can have locked the project during that check.
  if (isAutomationHeld(ctx, automation)) {
    return
  }
  // Once WSL owns the schedule, avoid churning skips on the retained local copy.
  if (refusal?.errorCode === 'wslMoveOwnedByHost') {
    await ctx.runs.advanceNextRun(automation.id, now)
    return
  }
  if (refusal && (await ctx.runs.repeatSkip(automation.id, refusal.error, scheduledFor))) {
    await ctx.runs.advanceNextRun(automation.id, now)
    return
  }

  // At most one scheduled run waits, to start or in its chat; later slots fold into one skip.
  if (
    scheduledRunQueued(ctx.store, automation.id, scheduledFor) ||
    (await earlierRunWaitsInChat(ctx.store, automation, target))
  ) {
    await recordQueuedSkip(ctx.runs, automation, scheduledFor)
    await ctx.runs.advanceNextRun(automation.id, now)
    return
  }

  const run = await ctx.runs.createRun(automation, scheduledFor)
  ctx.launch(automation, run, target, () => ctx.runs.advanceNextRun(automation.id, now))
}

/** Retries an occurrence whose agent failed to start, while it is still the latest and within Grace. */
export async function retryScheduledStart(
  ctx: AutomationTriggerRunContext,
  automation: Automation,
  scheduledFor: number,
  now: number
): Promise<void> {
  if (
    ctx.store.parts.automations.getLatestAutomationOccurrence(automation, now) !== scheduledFor ||
    missedBeyondGrace({
      automation,
      scheduledFor,
      now,
      wakeGateDelayMs: ctx.wakeGateDelayMs,
      spreadMs: ctx.store.parts.automations.getAutomationScheduleSpreadMs(automation, scheduledFor)
    })
  ) {
    return
  }
  const target = ctx.resolveTarget(automation)
  // A refusal records nothing: the failed run already shows, and a later tick asks again.
  if (
    (await ctx.describeRefusal(target, automation, 'scheduled')) ||
    isAutomationHeld(ctx, automation)
  ) {
    return
  }
  // Run now may have started during that check.
  if (scheduledStartRetryDue(ctx.store.listAutomationRuns(automation.id), now) !== scheduledFor) {
    return
  }
  const run = await ctx.runs.createRun(automation, scheduledFor)
  ctx.launch(automation, run, target)
}

const EARLIER_RUN_QUEUED = automationRunFailure('earlierRunQueued')

/** Another occurrence's row already waits behind a run that is still starting. */
function scheduledRunQueued(
  store: Pick<Store, 'listAutomationRuns'>,
  automationId: string,
  scheduledFor: number
): boolean {
  const runs = store.listAutomationRuns(automationId)
  return (
    runs.some((run) => run.status === 'dispatching') &&
    runs.some(
      (run) =>
        run.status === 'pending' && run.trigger === 'scheduled' && run.scheduledFor !== scheduledFor
    )
  )
}

async function recordQueuedSkip(
  runs: AutomationRunWriter,
  automation: Automation,
  scheduledFor: number
): Promise<void> {
  if (await runs.repeatSkip(automation.id, EARLIER_RUN_QUEUED.error, scheduledFor)) {
    return
  }
  const skipped = await runs.createRun(automation, scheduledFor)
  if (skipped.status === 'pending') {
    await runs.updateRun({
      runId: skipped.id,
      status: 'skipped_unavailable',
      workspaceId: automation.workspaceId,
      ...EARLIER_RUN_QUEUED
    })
  }
}

/**
 * Asked inside the automation's lane just before an event would start a new run, never for a fold, a
 * miss or a refusal. reserve may hold the event until a time (it starts nothing and is offered again
 * then), refuse it (it starts nothing), or give the event to start with and the id the run must have;
 * created sees the run before it is launched. check throws where the event is no longer this host's: asked
 * before anything of it is written, also for a fold, a miss or a refusal.
 */
export type EventStartGate = {
  check?(): void
  reserve(
    automation: Automation
  ): Promise<{ retryAt: number } | { refused: true } | { event: AutomationRunEvent; runId: string }>
  created(run: AutomationRun): void
}

/** The event was a message the bot answered: its turn, in this chat, ran it instead of a run of its own. */
export type EventInTurn = { inTurn: { worktreeId: string; sessionId: string } | null }

/** The event starts nothing: the automation's history shows why instead. */
export type EventSkip = { skip: AutomationRunFailure }

export type EventRunOptions = EventStartGate | EventInTurn | EventSkip

type EventAdmission = {
  run: AutomationRun
  launch?: { automation: Automation; target: AutomationRunTargetResult }
}

/** Dedupe on the source's key, fold repeats on a subject, apply Grace, then run as a schedule would. */
export async function runForEvent(
  ctx: AutomationTriggerRunContext,
  automationId: string,
  event: AutomationRunEvent,
  gate?: EventRunOptions
): Promise<AutomationRun | null> {
  if (gate && 'inTurn' in gate) {
    return await recordRunInTurn(ctx, automationId, event, gate.inTurn)
  }
  if (gate && 'skip' in gate) {
    return await ctx.inLane(automationId, async () => {
      const automation = matchingAutomation(ctx.store, automationId, event)
      const claimed =
        automation?.once && onceClaimed(automation, ctx.store.listAutomationRuns(automationId))
      return automation && !claimed && !eventRun(ctx.store, automationId, event)
        ? await recordMissedRun({
            runs: ctx.runs,
            automation,
            scheduledFor: event.occurredAt,
            event,
            failure: gate.skip
          })
        : null
    })
  }
  // Admit one event at a time, so two on one subject cannot both miss the run to fold into.
  const admitted = await ctx.inLane(automationId, () => admitEvent(ctx, automationId, event, gate))
  if (!admitted?.launch) {
    return admitted?.run ?? null
  }
  return await ctx.dispatch(admitted.launch.automation, admitted.run, admitted.launch.target)
}

async function admitEvent(
  ctx: AutomationTriggerRunContext,
  automationId: string,
  event: AutomationRunEvent,
  gate: EventStartGate | undefined
): Promise<EventAdmission | null> {
  const automation = takingAutomation(ctx.store, automationId, event)
  if (!automation) {
    return null
  }
  const seen = eventRun(ctx.store, automationId, event)
  // A wait here has no live run of its own; one from its old schedule must not take its event.
  let folded = seen ?? null
  if (!folded && !automation.once && event.subject !== undefined) {
    const active = ctx.store
      .listAutomationRuns(automationId)
      .find(
        (run) =>
          run.trigger === 'event' &&
          run.event?.subject === event.subject &&
          !isFinalAutomationRunStatus(run.status)
      )
    // An unreadable chat may be waiting with its prompt already sent, so it takes no new event.
    if (
      active &&
      !(active.status === 'dispatched' && (await runWaitsAtLimit(active).catch(() => true)))
    ) {
      gate?.check?.()
      folded = await ctx.runs.foldEvent(automationId, active.id, event)
    }
  }
  if (folded) {
    return { run: folded }
  }
  const scheduledFor = event.occurredAt
  // Events are never wake-gated, so no settle wait is credited.
  if (missedBeyondGrace({ automation, scheduledFor, now: Date.now(), wakeGateDelayMs: 0 })) {
    gate?.check?.()
    return { run: await recordMissedRun({ runs: ctx.runs, automation, scheduledFor, event }) }
  }
  const target = ctx.resolveTarget(automation)
  const refusal = await ctx.describeRefusal(target, automation, 'event')
  gate?.check?.()
  const repeated = refusal
    ? await ctx.runs.repeatSkip(automationId, refusal.error, scheduledFor, event)
    : null
  if (repeated) {
    return { run: repeated }
  }
  // It came while the event was looked at: left to come again.
  const waitForMove = () => {
    if (ctx.store.parts.automations.leavesWithBot(automation)) {
      throw new DeliverAgainError('its bot is being moved')
    }
  }
  waitForMove()
  const reserved = refusal || !gate ? null : await gate.reserve(automation)
  if (reserved && !('event' in reserved)) {
    return null
  }
  if (reserved) {
    waitForMove()
  }
  gate?.check?.()
  const run = await ctx.runs.createRun(
    automation,
    scheduledFor,
    'event',
    reserved?.event ?? event,
    reserved?.runId
  )
  if (reserved) {
    gate?.created(run)
  }
  return { run, launch: { automation, target } }
}

/** A source's late resend from before the automation existed or became a wait starts nothing. */
function matchingAutomation(
  store: Pick<Store, 'listAutomations'>,
  automationId: string,
  event: AutomationRunEvent
): Automation | null {
  const automation = store.listAutomations().find((entry) => entry.id === automationId)
  return automation?.enabled &&
    event.occurredAt >= waitMadeAt(automation) &&
    automation.on?.some((trigger) => trigger.id === event.triggerId)
    ? automation
    : null
}

/** The automation, while the event may start or be given its work. */
export function takingAutomation(
  store: Pick<Store, 'listAutomations' | 'listAutomationRuns'>,
  automationId: string,
  event: AutomationRunEvent
): Automation | null {
  const automation = matchingAutomation(store, automationId, event)
  if (!automation?.once) {
    return automation
  }
  const runs = store.listAutomationRuns(automationId)
  return onceClaimed(automation, runs) || onceHasRetryableStartFailure(automation, runs)
    ? null
    : automation
}

/** The run the source event already reached, if any. */
export function eventRun(
  store: Pick<Store, 'listAutomationRuns'>,
  automationId: string,
  event: Pick<AutomationRunEvent, 'key'>
): AutomationRun | undefined {
  return store
    .listAutomationRuns(automationId)
    .find((run) => run.trigger === 'event' && runHasEvent(run, event.key))
}

/**
 * An event a bot's conversation turn ran instead of a run of its own: recorded in the automation's
 * history as handled there, so a resend of it starts nothing. Null once the automation no longer
 * takes it, or another run already has it.
 */
async function recordRunInTurn(
  ctx: Pick<AutomationTriggerRunContext, 'store' | 'runs' | 'inLane'>,
  automationId: string,
  event: AutomationRunEvent,
  chat: EventInTurn['inTurn']
): Promise<AutomationRun | null> {
  return await ctx.inLane(automationId, async () => {
    const automation = matchingAutomation(ctx.store, automationId, event)
    if (!automation || eventRun(ctx.store, automationId, event)) {
      return null
    }
    const run = await ctx.runs.createRun(automation, event.occurredAt, 'event', event)
    return await ctx.runs.updateRun({
      runId: run.id,
      status: 'completed',
      handledInTurn: true,
      ...(chat
        ? { sessionKind: 'chat', chatSessionId: chat.sessionId, workspaceId: chat.worktreeId }
        : {})
    })
  })
}

/** Run now on an event automation replays its latest event, so it does what the next event would. */
export function latestAutomationEvent(
  store: Pick<Store, 'listAutomationRuns'>,
  automation: Automation
): AutomationRunEvent | undefined {
  if (!automation.on) {
    return undefined
  }
  // A run's event is the latest one folded into it, so pick by when events happened.
  return store
    .listAutomationRuns(automation.id)
    .map((run) => (run.errorCode === 'mailSenderNotConfirmed' ? undefined : run.event))
    .reduce<AutomationRunEvent | undefined>(
      (latest, event) =>
        event && (!latest || event.occurredAt > latest.occurredAt) ? event : latest,
      undefined
    )
}

import type { OrchestrationDb } from '../../db/orchestration-db'
import { parseDispatchUtcMs } from '../../db/messages/dispatch-read-mail'
import { hasRelayedWorkerReport } from '../../db/worker-presence/worker-presence-store'
import {
  commandDeadlineLeadId,
  commandDeadlineWakeId,
  formatDeadlineDuration
} from './worker-command-deadline-policy'
import { describeCommandDeadlineWorkerWake } from './worker-command-wait-wording'
import { reportWorkerModelWait } from './worker-model-wait-report'
import {
  stopReportId,
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { deliverWorkerCommandWake, type WorkerCommandWakeOutcome } from './worker-wake-delivery'

export type CommandDeadlineEvaluationInput = {
  db: OrchestrationDb
  target: WorkerTurnStopDispatch
  from: string
  waitKey: string
  turn: 'open' | 'ended'
  commands: readonly string[]
  waitStartedAt: number
  deadlineMs: number
  /** Awake elapsed ms since `waitStartedAt` (OS sleep excluded). */
  awakeElapsedMs: number
  /** Total OS sleep ms accumulated so far in this process (used to compute awake time since 1st wake). */
  sleptNowMs: number
  /** In-process record of when the 1st deadline fired and how much sleep had accumulated then. */
  firstDeadline?: { at: number; sleptAt: number }
  now: number
  lastOutput?: string
  reportMissingOutput?: boolean
  isStillValid?: () => boolean
  deps: WorkerTurnStopReportDeps
}

export type CommandDeadlineOutcome =
  | { status: 'wait'; remainingMs: number; firstDeadline?: { at: number; sleptAt: number } }
  | { status: 'armed-second'; remainingMs: number; firstDeadline: { at: number; sleptAt: number } }
  | { status: 'done' }

function parseStoredFirstDeadlineAt(row: { created_at: string; payload: string | null }): number {
  if (row.payload) {
    try {
      const parsed: unknown = JSON.parse(row.payload)
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'commandDeadlineAt' in parsed &&
        typeof parsed.commandDeadlineAt === 'number' &&
        Number.isFinite(parsed.commandDeadlineAt)
      ) {
        return parsed.commandDeadlineAt
      }
    } catch {
      // Fall back to SQLite's created_at timestamp below.
    }
  }
  return parseDispatchUtcMs(row.created_at)
}

function alreadyReportedLead(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  id: string
): boolean {
  const dispatchId = workerTurnStopDispatchId(target)
  return target.kind === 'local'
    ? db.getMessageById(id) !== undefined
    : hasRelayedWorkerReport(db, dispatchId, id)
}

/** Evaluates one command-wait deadline tick for a worker:
 *  - 1st deadline: wakes the worker once (or tells the lead right away if unwakeable).
 *  - 2nd deadline: wakes the worker again AND sends the lead one instant-steering note.
 *  Uses SQLite message IDs so dedupe and 1st-deadline timing survive Orca restarts. */
export function evaluateCommandDeadline(
  input: CommandDeadlineEvaluationInput
): CommandDeadlineOutcome | Promise<CommandDeadlineOutcome> {
  const { db, target, waitKey, deadlineMs, now, sleptNowMs, deps } = input
  const dispatchId = workerTurnStopDispatchId(target)
  const leadId = commandDeadlineLeadId(dispatchId, waitKey)
  const unwakeableId = stopReportId(dispatchId, `unwakeable:deadline:${waitKey}`)
  if (alreadyReportedLead(db, target, leadId) || alreadyReportedLead(db, target, unwakeableId)) {
    return { status: 'done' }
  }
  const firstWakeId = commandDeadlineWakeId(dispatchId, waitKey, 1)
  const storedFirstWake = target.kind === 'local' ? db.getMessageById(firstWakeId) : undefined
  const firstRecord =
    input.firstDeadline ??
    (storedFirstWake
      ? { at: parseStoredFirstDeadlineAt(storedFirstWake), sleptAt: sleptNowMs }
      : undefined)

  if (!firstRecord) {
    const remaining = deadlineMs - input.awakeElapsedMs
    if (remaining > 0) {
      return { status: 'wait', remainingMs: remaining }
    }
    const wakeCopy = describeCommandDeadlineWorkerWake(input.commands, deadlineMs, 1)
    const wakeResult = deliverWorkerCommandWake({
      db,
      target,
      from: input.from,
      wakeMessageId: firstWakeId,
      dedupeKey: `deadline:${waitKey}`,
      trigger: 'deadline',
      deadlineLabel: formatDeadlineDuration(deadlineMs),
      commands: input.commands,
      subject: wakeCopy.subject,
      body: wakeCopy.body,
      payload: JSON.stringify({ commandDeadlineAt: now }),
      isStillValid: input.isStillValid,
      deps
    })
    const finishFirst = (res: WorkerCommandWakeOutcome): CommandDeadlineOutcome => {
      if (res.outcome === 'failed') {
        return { status: 'wait', remainingMs: 5 * 60_000 }
      }
      if (res.outcome === 'reported-lead' || res.outcome === 'skipped-closed') {
        return { status: 'done' }
      }
      return {
        status: 'armed-second',
        remainingMs: deadlineMs,
        firstDeadline: { at: now, sleptAt: sleptNowMs }
      }
    }
    return wakeResult instanceof Promise ? wakeResult.then(finishFirst) : finishFirst(wakeResult)
  }

  const sleptSinceFirst = Math.max(0, sleptNowMs - firstRecord.sleptAt)
  const awakeSinceFirst = Math.max(0, now - firstRecord.at - sleptSinceFirst)
  const remainingSecond = deadlineMs - awakeSinceFirst
  if (remainingSecond > 0) {
    return { status: 'wait', remainingMs: remainingSecond, firstDeadline: firstRecord }
  }

  // Second deadline reached: wake the worker again AND send the lead one instant-steering note.
  const secondWakeId = commandDeadlineWakeId(dispatchId, waitKey, 2)
  const secondCopy = describeCommandDeadlineWorkerWake(input.commands, deadlineMs, 2)
  const sendLeadNote = (): CommandDeadlineOutcome => {
    reportWorkerModelWait(
      db,
      target,
      {
        from: input.from,
        kind: 'command-wait',
        turn: input.turn,
        stretchKey: waitKey,
        waitStartedAt: input.waitStartedAt,
        deadlineMs,
        commands: input.commands,
        waitedMs: Math.max(input.awakeElapsedMs, deadlineMs * 2),
        lastOutput: input.lastOutput,
        reportMissingOutput: input.reportMissingOutput
      },
      deps
    )
    return { status: 'done' }
  }
  const secondWake = deliverWorkerCommandWake({
    db,
    target,
    from: input.from,
    wakeMessageId: secondWakeId,
    // On occurrence 2, the 2nd-deadline lead note itself is the single lead notice (no double alert).
    dedupeKey: `deadline-2nd:${waitKey}`,
    trigger: 'deadline',
    deadlineLabel: formatDeadlineDuration(deadlineMs),
    commands: input.commands,
    subject: secondCopy.subject,
    body: secondCopy.body,
    isStillValid: input.isStillValid,
    deps: {
      notify: deps.notify,
      checkWorkerWakeability: (checkDb, checkTarget) =>
        deps.checkWorkerWakeability ? deps.checkWorkerWakeability(checkDb, checkTarget) : null
    }
  })
  const finishSecond = (res: WorkerCommandWakeOutcome): CommandDeadlineOutcome =>
    // If wakeability already reported an unwakeable escalation, avoid double-notifying the lead.
    res.outcome === 'reported-lead' || res.outcome === 'skipped-closed'
      ? { status: 'done' }
      : sendLeadNote()
  return secondWake instanceof Promise ? secondWake.then(finishSecond) : finishSecond(secondWake)
}

export type CommandDeadlineBatchSummary = {
  minRemainingMs?: number
  firstDeadline?: { at: number; sleptAt: number }
}

/** Resolves a batch of sync/async `evaluateCommandDeadline` calls without extra microtasks on the sync path. */
export function resolveCommandDeadlineBatch(
  results: readonly (CommandDeadlineOutcome | Promise<CommandDeadlineOutcome>)[],
  onSettled: (summary: CommandDeadlineBatchSummary) => void,
  onError: (error: unknown) => void
): void {
  const summarize = (outcomes: CommandDeadlineOutcome[]) => {
    let minRemainingMs: number | undefined
    let firstDeadline: { at: number; sleptAt: number } | undefined
    for (const outcome of outcomes) {
      if (outcome.status === 'armed-second') {
        firstDeadline = outcome.firstDeadline
        minRemainingMs =
          minRemainingMs === undefined
            ? outcome.remainingMs
            : Math.min(minRemainingMs, outcome.remainingMs)
      } else if (outcome.status === 'wait') {
        firstDeadline ??= outcome.firstDeadline
        minRemainingMs =
          minRemainingMs === undefined
            ? outcome.remainingMs
            : Math.min(minRemainingMs, outcome.remainingMs)
      }
    }
    onSettled({ minRemainingMs, firstDeadline })
  }
  if (results.some((r) => r instanceof Promise)) {
    void Promise.all(results.map((r) => Promise.resolve(r))).then(summarize, onError)
  } else {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verified none of results is a Promise above.
    summarize(results as CommandDeadlineOutcome[])
  }
}

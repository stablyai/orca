import type { ReadonlyAutomationRun } from '../../../shared/automations/history/automation-run'
import { SCHEDULED_START_WINDOW_MS } from '../../../shared/automations/scheduling/automation-schedule-spread'

/** The longest a late run waits after the late one before it, however far apart their slots were. */
const MAX_LATE_RUN_GAP_MS = 60 * 60 * 1000

/** Later than its spread and a tick: the machine slept or Orca was closed at its slot. */
export function isLateStart(scheduledFor: number, startsAt: number): boolean {
  return startsAt - scheduledFor > SCHEDULED_START_WINDOW_MS
}

/**
 * Starts late runs as far apart as their slots were, so a wake or a restart never starts them all at
 * once. Nothing is stored for a run in line, so a pause, an edit or a delete has nothing to undo.
 */
export class AutomationLateRunSpacing {
  private last: { scheduledFor: number; startedAt: number } | null = null
  /** The slot each automation in line is late for. */
  private readonly line = new Map<string, number>()
  /** When a late run last started before Orca restarted. */
  private lastBeforeRestart = -Infinity

  /** After a restart, the run history tells which late run started last. */
  restore(runs: readonly ReadonlyAutomationRun[], now: number): void {
    for (const { trigger, scheduledFor, dispatchedAt } of runs) {
      if (
        trigger === 'scheduled' &&
        dispatchedAt !== null &&
        dispatchedAt > this.lastBeforeRestart &&
        dispatchedAt <= now &&
        isLateStart(scheduledFor, dispatchedAt)
      ) {
        this.last = { scheduledFor, startedAt: dispatchedAt }
        this.lastBeforeRestart = dispatchedAt
      }
    }
  }

  /** Grace judges a late run before it gets in line, so waiting its turn never makes it missed. */
  isInLine(automationId: string, scheduledFor: number): boolean {
    return (
      this.line.get(automationId) === scheduledFor ||
      // Late already when a late run started before the restart: it was in line then.
      isLateStart(scheduledFor, this.lastBeforeRestart)
    )
  }

  /** False puts a late run in line until its turn; each pass asks again. */
  admits(run: { automationId: string; scheduledFor: number; now: number }): boolean {
    if (!isLateStart(run.scheduledFor, run.now) || this.turnAt(run) <= run.now) {
      return true
    }
    this.line.set(run.automationId, run.scheduledFor)
    return false
  }

  started(scheduledFor: number, now: number): void {
    if (isLateStart(scheduledFor, now)) {
      this.last = { scheduledFor, startedAt: now }
    }
  }

  private turnAt({ scheduledFor, now }: { scheduledFor: number; now: number }): number {
    // A start ahead of now was timed before the clock was set back.
    if (this.last === null || this.last.startedAt > now) {
      return now
    }
    const gapMs = Math.abs(scheduledFor - this.last.scheduledFor)
    return this.last.startedAt + Math.min(gapMs, MAX_LATE_RUN_GAP_MS)
  }
}

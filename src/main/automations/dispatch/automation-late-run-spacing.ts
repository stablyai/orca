import type {
  AutomationRun,
  ReadonlyAutomationRun
} from '../../../shared/automations/history/automation-run'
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
  /** The late runs the next one keeps its gap to: their agent opened, or may still open. */
  private starts: { scheduledFor: number; startedAt: number }[] = []
  /** The slot each automation in line is late for. */
  private readonly line = new Map<string, number>()
  /** When a late run last started before Orca restarted. */
  private lastBeforeRestart = -Infinity

  /** After a restart, the run history tells which late run started last. */
  restore(runs: readonly ReadonlyAutomationRun[], now: number): void {
    for (const { trigger, scheduledFor, launchedAt, dispatchedAt } of runs) {
      const startedAt = launchedAt ?? dispatchedAt
      if (
        trigger === 'scheduled' &&
        startedAt !== null &&
        startedAt > this.lastBeforeRestart &&
        startedAt <= now &&
        isLateStart(scheduledFor, startedAt)
      ) {
        this.starts = [{ scheduledFor, startedAt }]
        this.lastBeforeRestart = startedAt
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

  /** `launched` settles with the run; one that opened no agent (skipped, failed) gives its place back. */
  started(late: {
    scheduledFor: number
    now: number
    launched: Promise<AutomationRun | undefined>
  }): void {
    const { scheduledFor, now, launched } = late
    if (!isLateStart(scheduledFor, now)) {
      return
    }
    const start = { scheduledFor, startedAt: now }
    this.starts = this.starts.filter((earlier) => now - earlier.startedAt < MAX_LATE_RUN_GAP_MS)
    this.starts.push(start)
    void launched.then((run) => {
      if (run?.launchedAt) {
        start.startedAt = run.launchedAt
      } else {
        this.starts = this.starts.filter((earlier) => earlier !== start)
      }
    })
  }

  private turnAt({ scheduledFor, now }: { scheduledFor: number; now: number }): number {
    const turns = this.starts
      // A start ahead of now was timed before the clock was set back.
      .filter(({ startedAt }) => startedAt <= now)
      .map((start) => {
        const gapMs = Math.abs(scheduledFor - start.scheduledFor)
        return start.startedAt + Math.min(gapMs, MAX_LATE_RUN_GAP_MS)
      })
    return Math.max(now, ...turns)
  }
}

import type {
  AutomationRun,
  ReadonlyAutomationRun
} from '../../../shared/automations/history/automation-run'
import { SCHEDULED_START_WINDOW_MS } from '../../../shared/automations/scheduling/automation-schedule-spread'
import type { Store } from '../../persistence/loading-store/store'

/** The longest a late run waits after the late one before it, however far apart their slots were. */
const MAX_LATE_RUN_GAP_MS = 60 * 60 * 1000

/** Late starts closer than this came from one line; a slow or skipped run stretches the gap. */
const SAME_LINE_GAP_MS = 2 * MAX_LATE_RUN_GAP_MS

type LateRun = { automationId: string; scheduledFor: number; now: number }

/** Later than its spread and a tick: the machine slept or Orca was closed at its slot. */
export function isLateStart(scheduledFor: number, startsAt: number): boolean {
  return startsAt - scheduledFor > SCHEDULED_START_WINDOW_MS
}

/** The slot of every automation that is due late, by its id. */
export function lateDueSlots(
  store: Pick<Store, 'listAutomations' | 'getLatestAutomationOccurrence'>,
  now: number
): Map<string, number> {
  const slots = new Map<string, number>()
  for (const automation of store.listAutomations()) {
    if (automation.enabled && !automation.once && isLateStart(automation.nextRunAt, now)) {
      try {
        const slot = store.getLatestAutomationOccurrence(automation, now)
        if (slot !== null && isLateStart(slot, now)) {
          slots.set(automation.id, slot)
        }
      } catch {
        // The due pass itself records a schedule it cannot read.
      }
    }
  }
  return slots
}

/**
 * Starts late runs as far apart as their slots were, so a wake or a restart never starts them all at
 * once. Nothing is stored for a run in line, so a pause, an edit or a delete has nothing to undo.
 */
export class AutomationLateRunSpacing {
  /** The late runs the next one keeps its gap to: their agent opened, or may still open. */
  private starts: { scheduledFor: number; startedAt: number }[] = []
  /** The slot each automation in line is late for, since when it waits and until when it has to. */
  private readonly line = new Map<string, { scheduledFor: number; since: number; until: number }>()
  /** When the line a restart cut off began. */
  private cutOffLineBeganAt = -Infinity

  /** After a restart, the run history tells which late run started last and when its line began. */
  restore(runs: readonly ReadonlyAutomationRun[], now: number): void {
    const lateStarts = runs
      .flatMap(({ trigger, scheduledFor, startedAt: claimedAt, launchedAt }) =>
        // A run claimed on time is not late, however long its precheck kept its agent waiting.
        trigger === 'scheduled' &&
        claimedAt !== null &&
        isLateStart(scheduledFor, claimedAt) &&
        launchedAt !== undefined &&
        launchedAt <= now
          ? [{ scheduledFor, claimedAt, startedAt: launchedAt }]
          : []
      )
      .toSorted((a, b) => b.startedAt - a.startedAt)
    this.starts = lateStarts.filter(
      ({ startedAt }) => lateStarts[0].startedAt - startedAt < MAX_LATE_RUN_GAP_MS
    )
    let beganAt = lateStarts[0]?.claimedAt ?? -Infinity
    for (const { claimedAt, startedAt } of lateStarts) {
      if (beganAt - startedAt > SAME_LINE_GAP_MS) {
        break
      }
      // The others waited from the claim on, through its precheck too.
      beganAt = Math.min(beganAt, claimedAt)
    }
    this.cutOffLineBeganAt = beganAt
  }

  /** How long this run waited for its turn, which Grace must not count; time after its turn does. */
  waitedMs(run: LateRun): number {
    return Math.max(0, Math.min(run.now, this.place(run).until) - this.place(run).since)
  }

  /** False puts a late run in line until its turn; each pass asks again. */
  admits(run: LateRun): boolean {
    const { automationId, scheduledFor, now } = run
    const turnAt = this.turnAt(run)
    if (!isLateStart(scheduledFor, now) || turnAt <= now) {
      return true
    }
    this.line.set(automationId, {
      scheduledFor,
      since: this.place(run).since,
      // Passes are a minute apart, so a start shortly after its turn is still on time.
      until: turnAt + SCHEDULED_START_WINDOW_MS
    })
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

  private place(run: LateRun): { since: number; until: number } {
    const place = this.line.get(run.automationId)
    if (place?.scheduledFor === run.scheduledFor) {
      return place
    }
    // Late already when the line a restart cut off began: it was in that line.
    return isLateStart(run.scheduledFor, this.cutOffLineBeganAt)
      ? { since: this.cutOffLineBeganAt, until: this.turnAt(run) + SCHEDULED_START_WINDOW_MS }
      : { since: run.now, until: run.now }
  }

  private turnAt({ scheduledFor, now }: { scheduledFor: number; now: number }): number {
    const turns = this.starts
      // A start ahead of now was timed before the clock was set back.
      .filter(({ startedAt }) => startedAt <= now)
      .map((start) => {
        const gapMs = Math.abs(scheduledFor - start.scheduledFor)
        return start.startedAt + Math.min(gapMs, MAX_LATE_RUN_GAP_MS)
      })
    return Math.max(-Infinity, ...turns)
  }
}

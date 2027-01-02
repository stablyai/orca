import { BoundedMap } from '#shared/collections/bounded-map'
import {
  claudeRecord,
  claudeText,
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope,
  type ClaudeToolUse
} from '../structured/journal/claude-structured-item-translation'

const SCHEDULE_TOOLS = new Set(['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup'])
/** A cron Claude gave no id for: a subagent's, or one made before this process. */
const UNIDENTIFIED_CRON = ''
/** Claude's own cap on a /loop wakeup delay. */
const DUE_SOON_MS = 60 * 60_000
/** How late a due prompt may still start its turn. */
const FIRE_GRACE_MS = 5 * 60_000

/** Claude's schedules that start turns on their own. A fired one-shot stays until a list drops it. */
export class ClaudeLiveSchedules {
  private readonly calls = new BoundedMap<string, ClaudeToolUse>({ maxEntries: 64 })
  /** When each one-shot is due; null for a recurring cron or an unreported time. */
  private crons = new Map<string, number | null>()
  private wakeup = false
  private wakeupDueAt: number | null = null

  /** `unlisted`: a resumed or kept agent may bring schedules only its own list settles. */
  constructor(public unlisted = false) {}

  get any(): boolean {
    return this.wakeup || this.crons.size > 0
  }

  /** A /loop wakeup or one-shot due within the hour. Unlike `any`, each lapses once overdue. */
  dueSoon(now: number): boolean {
    return [this.wakeupDueAt, ...this.crons.values()].some(
      (dueAt) => dueAt !== null && now < dueAt + FIRE_GRACE_MS && dueAt <= now + DUE_SOON_MS
    )
  }

  /** Any schedule not known to be over, recurring crons included. */
  mayStillFire(now: number): boolean {
    const pending = (dueAt: number | null): boolean => dueAt === null || now < dueAt + FIRE_GRACE_MS
    return (
      this.unlisted ||
      (this.wakeup && pending(this.wakeupDueAt)) ||
      [...this.crons.values()].some(pending)
    )
  }

  observe(message: Record<string, unknown>): void {
    if (message.type === 'command_lifecycle') {
      this.fired(message.wakeup_source)
      return
    }
    if (message.type !== 'assistant' && (message.type !== 'user' || this.calls.size === 0)) {
      return
    }
    const envelope = readClaudeMessageEnvelope(message)
    if (!envelope) {
      return
    }
    for (const tool of claudeToolUses(envelope)) {
      if (SCHEDULE_TOOLS.has(tool.name)) {
        this.calls.set(tool.id, tool)
      }
    }
    if (this.calls.size === 0) {
      return
    }
    const results = claudeToolResults(envelope)
    for (const { toolUseId, failed } of results) {
      const call = this.calls.get(toolUseId)
      this.calls.delete(toolUseId)
      if (call && !failed) {
        // Claude omits the structured result from a subagent's frames.
        this.succeeded(call, results.length === 1 ? claudeRecord(message.tool_use_result) : null)
      }
    }
  }

  /** Merges Claude's own list; `complete` when no other schedule can be missing from it. */
  adopt(list: readonly unknown[], complete: boolean): void {
    if (!this.unlisted) {
      return
    }
    for (const entry of list) {
      const job = claudeRecord(entry)
      // Anything but a plain one-shot has no known end.
      const dueAt = job?.recurring === false ? reportedTime(job.next_fire_at) : null
      if (job?.loop === true && job.recurring === false) {
        this.wakeup = true
        this.wakeupDueAt ??= dueAt
      } else {
        this.crons.set(claudeText(job?.id) ?? UNIDENTIFIED_CRON, dueAt)
      }
    }
    this.unlisted = !complete
  }

  clear(): void {
    this.unlisted = false
    this.calls.clear()
    this.crons.clear()
    this.wakeup = false
    this.wakeupDueAt = null
  }

  /** The only sign of a schedule a resumed or kept agent brought from an earlier process. */
  private fired(source: unknown): void {
    if (source === 'loop_wakeup') {
      this.wakeup = true
    } else if (source === 'schedule_wakeup' && this.crons.size === 0) {
      this.crons.set(UNIDENTIFIED_CRON, null)
    }
  }

  private succeeded(call: ClaudeToolUse, result: Record<string, unknown> | null): void {
    const input = claudeRecord(call.input)
    if (call.name === 'CronCreate') {
      const recurring =
        result?.recurring === true ||
        (result?.recurring === undefined && input?.recurring !== false)
      this.crons.set(
        claudeText(result?.id) ?? UNIDENTIFIED_CRON,
        recurring ? null : reportedTime(result?.nextFireAt)
      )
    } else if (call.name === 'CronDelete') {
      this.crons.delete(String(input?.id))
    } else if (call.name === 'ScheduleWakeup') {
      this.wakeup = input?.stop !== true && result?.stopped !== true
      this.wakeupDueAt = this.wakeup ? reportedTime(result?.scheduledFor) : null
    } else if (Array.isArray(result?.jobs)) {
      this.unlisted = false
      this.crons = new Map(
        result.jobs.map((entry) => {
          const job = claudeRecord(entry)
          const id = claudeText(job?.id) ?? UNIDENTIFIED_CRON
          return [
            id,
            oneShotDueAt(job) ??
              (job?.recurring === true || !id ? null : (this.crons.get(id) ?? null))
          ]
        })
      )
    }
  }
}

function oneShotDueAt(job: Record<string, unknown> | null): number | null {
  return job?.recurring === true ? null : reportedTime(job?.nextFireAt)
}

function reportedTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

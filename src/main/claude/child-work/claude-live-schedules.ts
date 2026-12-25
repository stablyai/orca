import { BoundedMap } from '../../../shared/collections/bounded-map'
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

/** Claude's schedules that start turns on their own. A fired one-shot stays until a list drops it. */
export class ClaudeLiveSchedules {
  private readonly calls = new BoundedMap<string, ClaudeToolUse>({ maxEntries: 64 })
  private crons = new Set<string>()
  private wakeup = false

  get any(): boolean {
    return this.wakeup || this.crons.size > 0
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

  clear(): void {
    this.calls.clear()
    this.crons.clear()
    this.wakeup = false
  }

  /** The only sign of a schedule a resumed or kept agent brought from an earlier process. */
  private fired(source: unknown): void {
    if (source === 'loop_wakeup') {
      this.wakeup = true
    } else if (source === 'schedule_wakeup' && this.crons.size === 0) {
      this.crons.add(UNIDENTIFIED_CRON)
    }
  }

  private succeeded(call: ClaudeToolUse, result: Record<string, unknown> | null): void {
    const input = claudeRecord(call.input)
    if (call.name === 'CronCreate') {
      this.crons.add(claudeText(result?.id) ?? UNIDENTIFIED_CRON)
    } else if (call.name === 'CronDelete') {
      this.crons.delete(String(input?.id))
    } else if (call.name === 'ScheduleWakeup') {
      this.wakeup = input?.stop !== true
    } else if (Array.isArray(result?.jobs)) {
      this.crons = new Set(
        result.jobs.map((job) => claudeText(claudeRecord(job)?.id) ?? UNIDENTIFIED_CRON)
      )
    }
  }
}

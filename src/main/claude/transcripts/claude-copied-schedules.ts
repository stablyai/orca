import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import {
  claudeRecord,
  claudeToolResults,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'

const NOT_COPIED_NOTE =
  '[Orca: this chat is a fork. This task stayed with the original chat and does not run in this one. Do not say it is running here, and schedule it again only if the user asks.]'

type ScheduleResult = { tool: string; callId: string; result: Record<string, unknown> }

function scheduleResultReader(): (entry: SessionStoreEntry) => ScheduleResult | null {
  const calls = new Map<string, string>()
  return (entry) => {
    const row = claudeRecord(entry)
    const envelope = row && readClaudeMessageEnvelope({ ...row, session_id: row.sessionId })
    if (!envelope) {
      return null
    }
    for (const tool of claudeToolUses(envelope)) {
      if (tool.name === 'CronCreate' || tool.name === 'CronDelete' || tool.name === 'CronList') {
        calls.set(tool.id, tool.name)
      }
    }
    // A failed call's structured result is its error text.
    const result = claudeRecord(entry.toolUseResult)
    const answered =
      result && claudeToolResults(envelope).find((candidate) => calls.has(candidate.toolUseId))
    return answered
      ? { tool: calls.get(answered.toolUseId)!, callId: answered.toolUseId, result }
      : null
  }
}

function liveSchedules(source: readonly SessionStoreEntry[], now: number): Set<string> {
  const endsAt = new Map<string, number>()
  const read = scheduleResultReader()
  for (const entry of source) {
    const schedule = read(entry)
    if (!schedule) {
      continue
    }
    const { tool, result } = schedule
    if (tool === 'CronList' && Array.isArray(result.jobs)) {
      const listed = new Set(result.jobs.map((job) => claudeRecord(job)?.id))
      for (const id of endsAt.keys()) {
        if (!listed.has(id)) {
          endsAt.delete(id)
        }
      }
    } else if (tool === 'CronDelete') {
      endsAt.delete(String(result.id))
    } else if (tool === 'CronCreate') {
      const end =
        result.recurring === false
          ? Number(result.nextFireAt)
          : Date.parse(String(entry.timestamp)) + Number(result.maxAgeMs)
      endsAt.set(String(result.id), Number.isNaN(end) ? Infinity : end)
    }
  }
  return new Set([...endsAt].flatMap(([id, end]) => (end > now ? [id] : [])))
}

function withNote(message: unknown, callId: string): unknown {
  const envelope = claudeRecord(message)
  if (!envelope || !Array.isArray(envelope.content)) {
    return message
  }
  return {
    ...envelope,
    content: envelope.content.map((value) => {
      const block = claudeRecord(value)
      if (block?.type !== 'tool_result' || block.tool_use_id !== callId) {
        return value
      }
      return {
        ...block,
        content: Array.isArray(block.content)
          ? [...block.content, { type: 'text', text: NOT_COPIED_NOTE }]
          : [block.content, NOT_COPIED_NOTE].filter(Boolean).join('\n\n')
      }
    })
  }
}

/**
 * Claude re-arms each CronCreate it finds a structured result for, so a copy would run the source
 * chat's tasks a second time. Durable tasks live in the project's own file, not the transcript.
 */
export function leaveSchedulesWithSource(
  source: readonly SessionStoreEntry[],
  copied: SessionStoreEntry[],
  now = Date.now()
): { entries: SessionStoreEntry[]; sourceKeepsSchedules: boolean } {
  const omitted: string[] = []
  const read = scheduleResultReader()
  const entries = copied.map((entry) => {
    const schedule = read(entry)
    if (schedule?.tool !== 'CronCreate' || schedule.result.durable === true) {
      return entry
    }
    omitted.push(String(schedule.result.id))
    const { toolUseResult: _, ...kept } = entry
    return { ...kept, message: withNote(entry.message, schedule.callId) }
  })
  const live = omitted.length > 0 ? liveSchedules(source, now) : null
  return { entries, sourceKeepsSchedules: omitted.some((id) => live?.has(id)) }
}

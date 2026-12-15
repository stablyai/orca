import { BOT_QUIET_MARKER } from '../bot-quiet-result'
import { isRecord } from '../agent-status/child-work/agent-status-child-work-value-guards'
import { antigravityRunawayEcho } from '../agent-session/view/messages/antigravity-runaway-echo'
import { unwrapAntigravityTaskNoticeEcho } from '../agent-session/view/messages/antigravity-task-notice-unwrap'
import { parseAgentHookJson } from './request-body'
import { claudeMessageWithoutSyntheticText } from './providers/claude/transcripts/claude-synthetic-message'

export function parseTranscriptRecord(line: string): Record<string, unknown> | undefined {
  let entry: unknown
  try {
    entry = parseAgentHookJson(line)
  } catch {
    return undefined
  }
  return isRecord(entry) ? entry : undefined
}

export function extractAssistantTextFromLine(line: string): string | undefined {
  const record = parseTranscriptRecord(line)
  if (!record) {
    return undefined
  }
  if (record.type === 'assistant.message') {
    const data = record.data
    if (isRecord(data)) {
      const text = extractAssistantContentText(data.content)
      if (text) {
        return text
      }
    }
  }
  if (
    record.source === 'MODEL' &&
    record.type === 'PLANNER_RESPONSE' &&
    typeof record.content === 'string' &&
    record.content.trim().length > 0
  ) {
    if (antigravityRunawayEcho(record.content)) {
      return BOT_QUIET_MARKER
    }
    const cleaned = unwrapAntigravityTaskNoticeEcho(record.content)
    return cleaned === undefined ? record.content : (cleaned ?? undefined)
  }
  const effective = claudeMessageWithoutSyntheticText(record)
  if (!effective) {
    return undefined
  }
  const nestedMessage = isRecord(effective.message) ? effective.message : undefined
  const role =
    effective.role ??
    nestedMessage?.role ??
    (effective.type === 'assistant' ? 'assistant' : undefined)
  if (role !== 'assistant') {
    return undefined
  }
  const content = (nestedMessage ?? effective).content
  return extractAssistantContentText(content)
}

export function extractAssistantContentText(content: unknown): string | undefined {
  if (typeof content === 'string' && content.trim().length > 0) {
    return content
  }
  if (Array.isArray(content)) {
    for (const part of content) {
      if (isRecord(part)) {
        const text = part.text
        if (typeof text === 'string' && text.trim().length > 0) {
          return text
        }
      }
    }
  }
  return undefined
}

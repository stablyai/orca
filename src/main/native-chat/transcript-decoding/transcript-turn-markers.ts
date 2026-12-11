// Share provider boundary predicates so visible interruption rows and lifecycle settlement agree.

import { extractString } from '../../../shared/text/trimmed-string'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'

export function claudeInterruptedMessageId(record: Record<string, unknown>): string | undefined {
  if (record.type !== 'user') {
    return undefined
  }
  return extractString(record.interruptedMessageId) ?? undefined
}

const QODER_INTERRUPT_NOTICE = /^\[Request interrupted by user( for tool use)?\]$/

/** The uuid of Qoder's interrupt notice: a bare user text row, without Claude's `interruptedMessageId`. */
export function qoderInterruptRowId(record: Record<string, unknown>): string | undefined {
  if (record.type !== 'user') {
    return undefined
  }
  const content = asRecord(record.message)?.content
  const blocks = Array.isArray(content) ? content : [content]
  const block = blocks.length === 1 ? blocks[0] : undefined
  const text = typeof block === 'string' ? block : extractString(asRecord(block)?.text)
  return text && QODER_INTERRUPT_NOTICE.test(text.trim())
    ? (extractString(record.uuid) ?? undefined)
    : undefined
}

export const CODEX_EVENT_TURN_STARTED = 'task_started'
export const CODEX_EVENT_TURN_COMPLETE = 'task_complete'
export const CODEX_EVENT_TURN_ABORTED = 'turn_aborted'

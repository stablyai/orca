// What a forked command's own transcript line may contribute: its tool calls and results while it
// runs, and the text of its final message once its success is reported.

import type { NativeChatTextBlock } from '../../../shared/native-chat/native-chat-types'
import {
  claudeRecord,
  claudeText,
  claudeToolResults,
  claudeToolUses,
  type ClaudeMessageEnvelope,
  type ClaudeToolResult,
  type ClaudeToolUse
} from '../structured/journal/claude-structured-item-translation'

const NATIVE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Bound what one final message may hold. */
const REPORT_MAX_RECORDS = 64
const REPORT_MAX_TEXT = 512 * 1024

export type ClaudeForkedTranscriptScope = { sessionId: string; taskId: string }

export type ClaudeForkedTranscriptRecord =
  | {
      kind: 'assistant'
      uuid: string
      messageId: string | null
      stopReason: string | null
      calls: ClaudeToolUse[]
      text: string[]
    }
  | { kind: 'results'; uuid: string; results: ClaudeToolResult[] }

function typedBlocks(content: unknown[], type: string): Record<string, unknown>[] {
  return content.flatMap((value) => {
    const part = claudeRecord(value)
    return part?.type === type ? [part] : []
  })
}

/** Only complete conversation records this child wrote; prompts, metadata and bookkeeping are not. */
export function readClaudeForkedTranscriptRecord(
  line: string,
  scope: ClaudeForkedTranscriptScope
): ClaudeForkedTranscriptRecord | null {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  const record = claudeRecord(value)
  const role = record?.type
  const message = claudeRecord(record?.message)
  const uuid = claudeText(record?.uuid)
  const content: unknown[] | null =
    message && Array.isArray(message.content) ? message.content : null
  if (
    !record ||
    !message ||
    (role !== 'assistant' && role !== 'user') ||
    message.role !== role ||
    record.sessionId !== scope.sessionId ||
    record.agentId !== scope.taskId ||
    record.isSidechain !== true ||
    !uuid ||
    !NATIVE_UUID.test(uuid) ||
    record.isMeta === true ||
    record.isSynthetic === true ||
    record.isCompactSummary === true ||
    record.isVisibleInTranscriptOnly === true ||
    record.isApiErrorMessage === true ||
    record.error !== undefined ||
    record.apiError !== undefined ||
    message.model === '<synthetic>' ||
    !content
  ) {
    return null
  }
  const envelope = (type: string): ClaudeMessageEnvelope => ({
    sessionId: scope.sessionId,
    uuid,
    role,
    content: typedBlocks(content, type),
    messageId: claudeText(message.id),
    parentToolUseId: null
  })
  if (role === 'user') {
    const results = claudeToolResults(envelope('tool_result'))
    return results.length > 0 ? { kind: 'results', uuid, results } : null
  }
  return {
    kind: 'assistant',
    uuid,
    messageId: claudeText(message.id),
    stopReason: claudeText(message.stop_reason),
    calls: claudeToolUses(envelope('tool_use')),
    text: typedBlocks(content, 'text').flatMap((part) => {
      const text = claudeText(part.text)
      return text ? [text] : []
    })
  }
}

export type ClaudeForkedReportRow = { uuid: string; blocks: NativeChatTextBlock[] }

type Group = {
  messageId: string | null
  records: Extract<ClaudeForkedTranscriptRecord, { kind: 'assistant' }>[]
  textBytes: number
  overflow: boolean
}

/** Consecutive assistant records sharing a message id are one message; the last one, if it ended
 *  its turn with text and called no tool, is the child's report. */
export class ClaudeForkedReportCandidate {
  private group: Group | null = null

  observe(record: ClaudeForkedTranscriptRecord): void {
    if (record.kind === 'results') {
      this.group = null
      return
    }
    const group =
      this.group && record.messageId !== null && record.messageId === this.group.messageId
        ? this.group
        : { messageId: record.messageId, records: [], textBytes: 0, overflow: false }
    this.group = group
    group.textBytes += record.text.reduce((total, text) => total + text.length, 0)
    group.overflow ||=
      group.records.length >= REPORT_MAX_RECORDS || group.textBytes > REPORT_MAX_TEXT
    if (!group.overflow) {
      group.records.push(record)
    }
  }

  /** The report's rows in order, one per native record with text; null when there is none. */
  report(presentation: string): ClaudeForkedReportRow[] | null {
    const group = this.group
    const last = group?.records.at(-1)
    if (
      !group ||
      !last ||
      group.overflow ||
      last.stopReason !== 'end_turn' ||
      group.records.some((record) => record.calls.length > 0)
    ) {
      return null
    }
    const rows = group.records.flatMap((record) =>
      record.text.length > 0
        ? [
            {
              uuid: record.uuid,
              blocks: record.text.map((text) => ({ type: 'text' as const, text, presentation }))
            }
          ]
        : []
    )
    return rows.some((row) => row.blocks.some((block) => /\S/.test(block.text))) ? rows : null
  }
}

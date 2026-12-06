import type { AiVaultSessionPreviewMessage } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { asRecord } from '../../parsing/session-record-fields'
import { parseJsonObject } from '../../parsing/session-json-object'
import {
  decodeSessionMessage,
  type SessionMessageDecodeOptions
} from '../../transcripts/session-decoded-message'

import { timestampIso } from '../../parsing/session-scanner-accumulator'
import { transcriptMessagesFromDecodedMessage } from '../../transcripts/session-transcript-message-content'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'

export function mapPreviewRole(type: string | null): AiVaultSessionPreviewMessage['role'] {
  if (type === 'user' || type === 'assistant' || type === 'system' || type === 'tool') {
    return type
  }
  return 'unknown'
}

export function publishOpenCode2Capture(
  rows: Iterable<{ data: string; type: string | null; time_created: number }>,
  sink: TranscriptMessageSink
): void {
  for (const row of rows) {
    const message = decodeOpenCode2Message(
      row.data,
      mapPreviewRole(row.type),
      timestampIso(row.time_created)
    )
    for (const transcript of transcriptMessagesFromDecodedMessage(message)) {
      sink.push(transcript)
    }
  }
}

export function extractOpenCode2MessageText(data: string): string | null {
  const record = parseJsonObject(data)
  if (typeof record?.text === 'string') {
    return record.text
  }
  if (Array.isArray(record?.text)) {
    return record.text.filter((part): part is string => typeof part === 'string').join('\n') || null
  }
  if (!Array.isArray(record?.content)) {
    return null
  }
  return (
    record.content
      .flatMap((value) => {
        const item = asRecord(value)
        return item?.type === 'text' && typeof item.text === 'string' ? [item.text] : []
      })
      .join('\n') || null
  )
}

export function decodeOpenCode2Message(
  data: string,
  role: AiVaultSessionPreviewMessage['role'],
  timestamp: string | null,
  options: SessionMessageDecodeOptions = {}
) {
  const record = parseJsonObject(data)
  const content = Array.isArray(record?.content)
    ? record.content.flatMap((value) => {
        const item = asRecord(value)
        if (item?.type !== 'tool') {
          return [value]
        }
        if (options.includeTools === false) {
          return []
        }
        const state = asRecord(item.state)
        return [
          { type: 'tool_use', name: item.name, input: state?.input },
          { type: 'tool_result', content: state?.content }
        ]
      })
    : record?.text
  return decodeSessionMessage(role, content, timestamp, options)
}

export function parseOpenCode2MessageRow(value: unknown) {
  const row = asRecord(value)
  if (
    typeof row?.id !== 'string' ||
    typeof row.data !== 'string' ||
    typeof row.type !== 'string' ||
    typeof row.time_created !== 'number'
  ) {
    throw new Error('OpenCode 2 transcript contains an invalid message')
  }
  return { id: row.id, data: row.data, type: row.type, time_created: row.time_created }
}

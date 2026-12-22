import {
  extractFreehandMessageRecords,
  stripFreehandContextBlock
} from '../../../../shared/agent-hook-listener/providers/freehand/freehand-session-files'
import { extractString } from '../../../../shared/text/trimmed-string'
import { asRecord } from '../../parsing/session-record-fields'

export type FreehandTranscriptMessage = {
  role: 'user' | 'assistant'
  text: string
}

function extractTranscriptItemText(content: unknown): string {
  if (typeof content === 'string') {
    return content.trim()
  }
  if (!Array.isArray(content)) {
    return ''
  }
  const parts: string[] = []
  for (const part of content) {
    const record = asRecord(part)
    if (!record) {
      continue
    }
    const type = extractString(record.type)
    if (type && type !== 'text' && type !== 'input_text' && type !== 'output_text') {
      continue
    }
    if (typeof record.text === 'string' && record.text.length > 0) {
      parts.push(record.text)
    }
  }
  return parts.join('').trim()
}

/** Extracts user/assistant messages from Freehand 0.1.6+ transcript.json (wrapped or bare array). */
export function parseFreehandTranscriptMessages(
  transcriptJson: string | null | undefined
): FreehandTranscriptMessage[] {
  if (!transcriptJson) {
    return []
  }
  try {
    const items = extractFreehandMessageRecords(JSON.parse(transcriptJson))
    if (!items) {
      return []
    }
    const messages: FreehandTranscriptMessage[] = []
    for (const item of items) {
      const entry = asRecord(item)
      const role = entry ? extractString(entry.role) : null
      if (role !== 'user' && role !== 'assistant') {
        continue
      }
      const rawText = extractTranscriptItemText(entry?.content)
      const text = role === 'user' ? stripFreehandContextBlock(rawText) : rawText
      if (text) {
        messages.push({ role, text })
      }
    }
    return messages
  } catch {
    return []
  }
}

export function transcriptHasUsableMessages(transcriptJson: string | null): boolean {
  return parseFreehandTranscriptMessages(transcriptJson).length > 0
}

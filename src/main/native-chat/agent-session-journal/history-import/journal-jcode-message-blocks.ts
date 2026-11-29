import { arrayValue, asRecord } from '../../../ai-vault/parsing/session-record-fields'
import type {
  NativeChatBlock,
  NativeChatRole
} from '../../../../shared/native-chat/native-chat-types'
import { extractString } from '../../../../shared/text/trimmed-string'

/** Internal display roles and scheduled runs must not seed chat history. */
export function isInjectedContextMessage(message: Record<string, unknown>): boolean {
  if (message.display_role === 'system' || message.display_role === 'background_task') {
    return true
  }
  if (message.role === 'system') {
    return true
  }
  const content = message.content
  if (typeof content === 'string') {
    return isInjectedPrefix(content)
  }
  return arrayValue(content).some((raw) => {
    const block = asRecord(raw)
    return block?.type === 'text' && isInjectedPrefix(extractString(block.text))
  })
}

/** Only text blocks are checked; a tool result can be megabytes and never a reminder. */
function isInjectedPrefix(text: string | null): boolean {
  return Boolean(text?.startsWith('[Scheduled task]') || text?.startsWith('<system-reminder>'))
}

export type ImportedBlock = {
  role: NativeChatRole
  block: NativeChatBlock
  /** Appended to the message id, so split blocks keep stable, distinct record ids. */
  suffix: string
}

function hasImagePart(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(hasImagePart)
  }
  const record = asRecord(value)
  if (!record) {
    return false
  }
  return record.type === 'image' || Object.values(record).some(hasImagePart)
}

function toolResultOutput(value: unknown): string {
  const text = toolResultText(value)
  if (text !== null) {
    return text
  }
  // An image-only result has no text, so the JSON fallback would copy its base64 payload whole.
  if (hasImagePart(value)) {
    return '[image omitted]'
  }
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** Tool output is history, not a title: keep its full length and line breaks. */
function toolResultText(value: unknown): string | null {
  if (typeof value === 'string') {
    return value
  }
  if (!Array.isArray(value)) {
    return null
  }
  const parts: string[] = []
  for (const item of value) {
    if (typeof item === 'string') {
      if (item.length > 0) {
        parts.push(item)
      }
      continue
    }
    const record = asRecord(item)
    const text =
      typeof record?.text === 'string'
        ? record.text
        : typeof record?.content === 'string'
          ? record.content
          : null
    if (text !== null && text.length > 0) {
      parts.push(text)
    }
  }
  return parts.length > 0 ? parts.join(' ') : null
}

/** Jcode keeps arguments as an object, but older snapshots may carry a JSON string. */
function toolInput(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value ?? {}
  }
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

export function contentBlocks(
  content: unknown,
  messageRole: 'user' | 'assistant' | 'tool'
): ImportedBlock[] {
  const blocks =
    typeof content === 'string' ? [{ type: 'text', text: content }] : arrayValue(content)
  const imported: ImportedBlock[] = []
  for (const [index, raw] of blocks.entries()) {
    const block = asRecord(raw)
    if (!block) {
      continue
    }
    const suffix = `:${index}`
    const type = extractString(block.type)
    if (type === 'text') {
      const text = extractString(block.text)
      if (text) {
        imported.push({ role: messageRole, block: { type: 'text', text }, suffix })
      }
    } else if (type === 'reasoning') {
      const text = extractString(block.text)
      if (text) {
        imported.push({ role: 'reasoning', block: { type: 'text', text }, suffix })
      }
    } else if (type === 'tool_use') {
      const callId = extractString(block.id)
      imported.push({
        role: 'assistant',
        block: {
          type: 'tool-call',
          name: extractString(block.name) ?? 'tool',
          input: toolInput(block.input),
          ...(callId ? { callId } : {})
        },
        suffix
      })
    } else if (type === 'tool_result') {
      const callId = extractString(block.tool_use_id)
      imported.push({
        role: 'tool',
        block: {
          type: 'tool-result',
          output: toolResultOutput(block.content),
          ...(block.is_error === true || block.isError === true ? { isError: true } : {}),
          ...(callId ? { callId } : {})
        },
        suffix
      })
    }
    // Images stay out of the journal: Jcode stores base64, which would exceed its row budget.
    // tool_reference is display metadata for the following tool call.
  }
  return imported
}

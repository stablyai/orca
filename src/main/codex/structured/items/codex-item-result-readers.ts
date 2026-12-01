import {
  readFirstString,
  readRecord,
  readString,
  readTextContent
} from '../../app-server/codex-item-field-readers'
import type { CodexThreadItem } from './codex-thread-item-identity'

export function codexCommandOutput(item: CodexThreadItem): string | null {
  return readFirstString(item, ['aggregatedOutput', 'aggregated_output'])
}

export function codexReasoningText(item: CodexThreadItem): string | null {
  return (
    readTextContent(item, 'text') ??
    readTextContent(item, 'summary') ??
    readTextContent(item, 'content')
  )
}

export function toolCallArguments(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) {
    return value === null || value === undefined ? null : { arguments: value }
  }
  return Array.isArray(value) ? { arguments: value } : Object.keys(value).length > 0 ? value : null
}

export function mcpToolOutput(item: CodexThreadItem): string | null {
  return (
    readString(readRecord(item.error), 'message') ??
    readTextContent(readRecord(item.result), 'content')
  )
}

export function codexDynamicToolOutput(item: CodexThreadItem): string | null {
  if (!Array.isArray(item.contentItems)) {
    return null
  }
  const parts = item.contentItems.flatMap((value) => {
    const part = readRecord(value)
    if (part.type === 'inputImage') {
      return ['[image]']
    }
    if (part.type === 'inputAudio') {
      return ['[audio]']
    }
    const text = readString(part, 'text')
    return text === null ? [] : [text]
  })
  return parts.length > 0 ? parts.join('\n') : null
}

export function codexWebSearchInput(item: CodexThreadItem): Record<string, unknown> | null {
  const action = readRecord(item.action)
  const fields: [string, unknown][] = [
    ['url', readString(action, 'url')],
    ['pattern', readString(action, 'pattern')],
    ['description', readString(action, 'type')],
    ['action', item.action ?? null]
  ]
  const query = readString(item, 'query') ?? readString(action, 'query')
  const present = fields.filter(([, value]) => value !== null)
  // A blank query prevents the run header from falling back to raw JSON.
  return query === null && present.length === 0
    ? null
    : { query: query ?? '', ...Object.fromEntries(present) }
}

/** Web search has no status; action presence signals completion even when query is empty. */

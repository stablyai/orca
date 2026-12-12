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

export type CodexCappedOutputMeta = { head: string; byteLength: number; digest: string }

const CODEX_CAPPED_OUTPUT_META = Symbol('codexCappedOutputMeta')

export function attachCodexCappedOutputMeta(
  payload: Record<string, unknown>,
  meta: CodexCappedOutputMeta
): Record<string, unknown> {
  return { ...payload, [CODEX_CAPPED_OUTPUT_META]: meta }
}

/** The whole output's size and digest, only while `text` is still the cut copy they were taken with. */
export function readCodexCappedOutputMeta(
  item: CodexThreadItem,
  text: string
): CodexCappedOutputMeta | null {
  if (!(CODEX_CAPPED_OUTPUT_META in item)) {
    return null
  }
  const { head, byteLength, digest } = readRecord(item[CODEX_CAPPED_OUTPUT_META])
  // A later observation merged over this item may have replaced the output the facts describe.
  return head === text && typeof byteLength === 'number' && typeof digest === 'string'
    ? { head: text, byteLength, digest }
    : null
}

/** Preserve names for exact dispatch; qualify by server or namespace to avoid tool collisions. */
export function qualifiedToolCallName(
  item: CodexThreadItem,
  scopeKey: 'server' | 'namespace',
  fallback: string,
  defaultScope?: string
): string {
  const tool = readString(item, 'tool')
  const scope = readString(item, scopeKey) ?? defaultScope ?? null
  return tool === null ? fallback : scope === null ? tool : `${scope}/${tool}`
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

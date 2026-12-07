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

export type CodexCappedOutputMeta = { byteLength: number; digest: string }

const CODEX_CAPPED_OUTPUT_META = Symbol('codexCappedOutputMeta')

export function attachCodexCappedOutputMeta(
  payload: Record<string, unknown>,
  meta: CodexCappedOutputMeta
): Record<string, unknown> {
  return { ...payload, [CODEX_CAPPED_OUTPUT_META]: meta }
}

export function readCodexCappedOutputMeta(item: CodexThreadItem): CodexCappedOutputMeta | null {
  const meta = (item as Record<PropertyKey, unknown>)[CODEX_CAPPED_OUTPUT_META]
  return meta &&
    typeof meta === 'object' &&
    typeof (meta as CodexCappedOutputMeta).byteLength === 'number' &&
    typeof (meta as CodexCappedOutputMeta).digest === 'string'
    ? (meta as CodexCappedOutputMeta)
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

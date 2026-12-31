import {
  ROUTING_KEY_ERROR,
  ROUTING_KEY_ID,
  ROUTING_KEY_RESULT,
  scanLeadingJsonRoutingEnvelope
} from '#shared/json-stream/json-rpc-routing-envelope'

/**
 * Agent lines are gated by their leading envelope fields (`id`, `method`, `type`), which every
 * supported agent writes before its payload. The scan stops at the first object value and never
 * reads past this many chars, so a notification or a plain Claude frame is never parsed.
 */
const ENVELOPE_SCAN_CHARS = 4096
const NON_SPACE = /\S/
/** Envelope fields read before the scan gives up and the substring gate decides. */
const ENVELOPE_MAX_FIELDS = 32

/** Codex resolves a server request elsewhere (another client, a timeout) and says so with this. */
export const RESOLVED_METHOD = 'serverRequest/resolved'
const RESOLVED_METHOD_ESCAPED = 'serverRequest\\/resolved'

/** JSON may spell a key or method with escapes (`"m\u0065thod"`, `\u002f`); such lines take the slow path. */
const ESCAPED_LETTER = /\\u00[2-7][0-9a-fA-F]/

/** Fire-and-forget Pi extension UI methods that never take an `extension_ui_response`. */
export const EXTENSION_UI_DECORATIONS: ReadonlySet<string> = new Set([
  'notify',
  'setStatus',
  'setWidget',
  'setTitle',
  'setEditorText',
  'set_editor_text'
])

export function mayHideKey(line: string): boolean {
  return line.includes('\\u00') && ESCAPED_LETTER.test(line)
}

/** A client line without these substrings can't be a request, a cancel or an answer. */
export function mayCarryKey(line: string): boolean {
  return line.includes('"id"') || line.includes('control_') || mayHideKey(line)
}

export function rpcId(value: unknown): string | null {
  return typeof value === 'number' || typeof value === 'string'
    ? `j:${JSON.stringify(value)}`
    : null
}

export const controlId = (value: unknown): string | null =>
  typeof value === 'string' ? `c:${value}` : null

export const extensionUiId = (value: unknown): string | null =>
  typeof value === 'number' || typeof value === 'string' ? `e:${JSON.stringify(value)}` : null

/** Pi dialogs stay below the relay's stdout-pause cap so `agent_end` can always sweep timed-out ones. */
export const MAX_EXTENSION_UI_DIALOGS = 64
export const MAX_EXTENSION_UI_CHARS = 4 * 1024 * 1024

export const isExtensionUiKey = (key: string): boolean => key.startsWith('e:')

export function pruneExtensionUiDialogs(
  dialogKeys: Iterable<string>,
  overBudget: () => boolean,
  evict: (key: string) => void
): void {
  if (!overBudget()) {
    return
  }
  for (const key of dialogKeys) {
    evict(key)
    if (!overBudget()) {
      return
    }
  }
}

function firstNonSpaceIndex(line: string): number {
  const len = line.length
  let index = 0
  while (index < len) {
    const code = line.charCodeAt(index)
    if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) {
      index++
    } else if (code > 0x7f && !NON_SPACE.test(line[index]!)) {
      index++
    } else {
      return index
    }
  }
  return -1
}

function mayClassifyBySubstring(
  line: string,
  awaitingAnswer: boolean,
  hasExtensionUiDialogs: boolean
): boolean {
  const maybeRequest =
    line.includes('"method"') &&
    (line.includes('"id"') ||
      line.includes(RESOLVED_METHOD) ||
      line.includes(RESOLVED_METHOD_ESCAPED))
  const maybeAnswer = awaitingAnswer && (line.includes('"result"') || line.includes('"error"'))
  const maybeAgentEnd = hasExtensionUiDialogs && line.includes('"agent_end"')
  return (
    maybeRequest || maybeAnswer || maybeAgentEnd || line.includes('control_') || mayHideKey(line)
  )
}

/** False for a line the envelope alone shows is none of those, which is nearly every line. */
export function mayClassifyAgentLine(
  line: string,
  awaitingAnswer: boolean,
  awaitingInitialize: boolean,
  hasExtensionUiDialogs: boolean
): boolean {
  const start = firstNonSpaceIndex(line)
  if (start === -1 || line.charCodeAt(start) !== 0x7b) {
    return false
  }
  const head =
    start === 0 && line.length <= ENVELOPE_SCAN_CHARS
      ? line
      : line.slice(start, start + ENVELOPE_SCAN_CHARS)
  const scan = scanLeadingJsonRoutingEnvelope(head, ENVELOPE_MAX_FIELDS)
  if (!scan.complete) {
    // Repeated routing key or cut off by the window/field limit: fall back to the substring gate.
    return mayClassifyBySubstring(line, awaitingAnswer, hasExtensionUiDialogs)
  }
  const hasId = (scan.seenMask & ROUTING_KEY_ID) !== 0
  const { method, type } = scan
  if (type === 'extension_ui_request') {
    return typeof method === 'string' && !EXTENSION_UI_DECORATIONS.has(method) && hasId
  }
  if (type === 'agent_end') {
    return hasExtensionUiDialogs
  }
  if (typeof method === 'string') {
    return method === RESOLVED_METHOD || hasId
  }
  if (awaitingAnswer && (scan.seenMask & (ROUTING_KEY_RESULT | ROUTING_KEY_ERROR)) !== 0) {
    return true
  }
  return (
    type === 'control_request' ||
    type === 'control_cancel_request' ||
    (type === 'control_response' && awaitingInitialize)
  )
}

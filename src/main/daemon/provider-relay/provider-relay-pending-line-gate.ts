import {
  leadingJsonEnvelope,
  type LeadingProperty
} from '../../../shared/json-stream/json-rpc-record-prefix'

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
/** The envelope keys that decide how a line is handled; a repeat of any other key is irrelevant. */
const ROUTING_KEYS = new Set(['id', 'method', 'type', 'request_id', 'result', 'error'])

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
  keys: () => Iterable<string>,
  overBudget: () => boolean,
  evict: (key: string) => void
): void {
  while (overBudget()) {
    let oldest: string | undefined
    for (const key of keys()) {
      if (key.startsWith('e:')) {
        oldest = key
        break
      }
    }
    if (oldest === undefined) {
      break
    }
    evict(oldest)
  }
}

export type AgentLineGateState = {
  awaitingAnswer: boolean
  awaitingInitialize: boolean
  hasExtensionUiDialogs: boolean
}

function mayClassifyBySubstring(line: string, state: AgentLineGateState): boolean {
  const maybeRequest =
    line.includes('"method"') &&
    (line.includes('"id"') ||
      line.includes(RESOLVED_METHOD) ||
      line.includes(RESOLVED_METHOD_ESCAPED))
  const maybeAnswer =
    state.awaitingAnswer && (line.includes('"result"') || line.includes('"error"'))
  const maybeAgentEnd = state.hasExtensionUiDialogs && line.includes('"agent_end"')
  return (
    maybeRequest || maybeAnswer || maybeAgentEnd || line.includes('control_') || mayHideKey(line)
  )
}

/** False for a line the envelope alone shows is none of those, which is nearly every line. */
export function mayClassifyAgentLine(line: string, state: AgentLineGateState): boolean {
  const start = line.search(NON_SPACE)
  if (start === -1 || line[start] !== '{') {
    return false
  }
  const head = line.slice(start, start + ENVELOPE_SCAN_CHARS)
  const { properties, complete } = leadingJsonEnvelope(head, {
    stopAtContainer: true,
    maxFields: ENVELOPE_MAX_FIELDS
  })
  const routing = properties.filter((property) => ROUTING_KEYS.has(property.key))
  if (new Set(routing.map((property) => property.key)).size !== routing.length) {
    // JSON.parse keeps a repeated key's last value, which the envelope gate must not second-guess.
    return mayClassifyBySubstring(line, state)
  }
  if (!complete) {
    // Cut by the window or the field limit: undecided, so gated by the substring test the base
    // used for every agent line; such lines are never parsed more often than before.
    return mayClassifyBySubstring(line, state)
  }
  const field = (key: string): LeadingProperty | undefined =>
    properties.find((property) => property.key === key)
  const method = field('method')?.value
  const type = field('type')?.value
  if (type === 'extension_ui_request') {
    return (
      typeof method === 'string' &&
      !EXTENSION_UI_DECORATIONS.has(method) &&
      field('id') !== undefined
    )
  }
  if (type === 'agent_end') {
    return state.hasExtensionUiDialogs
  }
  if (typeof method === 'string') {
    return method === RESOLVED_METHOD || field('id') !== undefined
  }
  if (state.awaitingAnswer && (field('result') || field('error'))) {
    return true
  }
  return (
    type === 'control_request' ||
    type === 'control_cancel_request' ||
    (type === 'control_response' && state.awaitingInitialize)
  )
}
